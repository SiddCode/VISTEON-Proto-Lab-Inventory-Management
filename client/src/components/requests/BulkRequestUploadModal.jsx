import React, { useState, useRef, useEffect } from 'react';
import Modal from '../common/Modal';
import { requestService } from '../../services/requestService';
import { useAuth } from '../../context/AuthContext';
import { useNotification } from '../../context/NotificationContext';
import { TeamBadge } from '../common/Badge';
import { getTodayISTDateInput } from '../../utils/dateTime';
import {
  FileSpreadsheet,
  Upload,
  Download,
  AlertTriangle,
  CheckCircle2,
  XCircle,
  Ban,
  Trash2,
  GitMerge,
  RefreshCw,
  Lock,
} from 'lucide-react';

function StatusBadge({ status }) {
  const map = {
    AVAILABLE: {
      cls: 'bg-emerald-50 text-emerald-700 border-emerald-200',
      label: 'Available',
    },
    LOW_STOCK_WARNING: {
      cls: 'bg-amber-50 text-amber-800 border-amber-300',
      label: 'Low Stock Warning',
    },
    INSUFFICIENT_STOCK: {
      cls: 'bg-rose-50 text-rose-700 border-rose-200',
      label: 'Insufficient Stock',
    },
    OUT_OF_STOCK: {
      cls: 'bg-red-100 text-red-800 border-red-300',
      label: 'Out of Stock',
    },
    COMPONENT_NOT_FOUND: {
      cls: 'bg-gray-100 text-gray-700 border-gray-300',
      label: 'Component Not Found',
    },
    INVALID_ROW: {
      cls: 'bg-rose-100 text-rose-800 border-rose-300',
      label: 'Invalid Row',
    },
    DUPLICATE_ROW: {
      cls: 'bg-orange-50 text-[#C96311] border-orange-300',
      label: 'Duplicate Part Number',
    },
  };
  const cfg = map[status] || { cls: 'bg-gray-100 text-gray-700 border-gray-200', label: status };
  return (
    <span className={`inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold border ${cfg.cls}`}>
      {cfg.label}
    </span>
  );
}

const computeClientSummary = (rows) => ({
  totalRows: rows.length,
  validCount: rows.filter((r) => r.canSubmit).length,
  availableCount: rows.filter((r) => r.status === 'AVAILABLE').length,
  warningCount: rows.filter((r) => r.status === 'LOW_STOCK_WARNING').length,
  insufficientCount: rows.filter((r) => r.status === 'INSUFFICIENT_STOCK').length,
  outOfStockCount: rows.filter((r) => r.status === 'OUT_OF_STOCK').length,
  notFoundCount: rows.filter((r) => r.status === 'COMPONENT_NOT_FOUND').length,
  invalidRowCount: rows.filter((r) => r.status === 'INVALID_ROW').length,
  duplicateRowCount: rows.filter((r) => r.status === 'DUPLICATE_ROW').length,
  excludedCount: rows.filter((r) => !r.canSubmit).length,
  totalValidQuantity: rows.filter((r) => r.canSubmit).reduce((s, r) => s + (r.requiredQuantity || 0), 0),
});

export default function BulkRequestUploadModal({ isOpen, onClose, onSuccess }) {
  const { user } = useAuth();
  const { notifySuccess, notifyError } = useNotification();

  const fileInputRef = useRef(null);
  const submitLockRef = useRef(false);

  const [selectedFile, setSelectedFile] = useState(null);
  const [parsing, setParsing] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [downloadingReport, setDownloadingReport] = useState(false);

  const [previewData, setPreviewData] = useState(null);
  const [rows, setRows] = useState([]);
  const [requiredDate, setRequiredDate] = useState(() => getTodayISTDateInput());
  const [purpose, setPurpose] = useState('');
  const [confirmAck, setConfirmAck] = useState(true);

  useEffect(() => {
    if (isOpen) {
      setRequiredDate(getTodayISTDateInput());
    } else {
      setSelectedFile(null);
      setPreviewData(null);
      setRows([]);
      setPurpose('');
      setParsing(false);
      setSubmitting(false);
      submitLockRef.current = false;
    }
  }, [isOpen]);

  const handleDownloadSample = async () => {
    try {
      const blob = await requestService.downloadSampleRequestTemplate();
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'VISTEON_Bulk_Request_Template.xlsx';
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.URL.revokeObjectURL(url);
      notifySuccess('Downloaded VISTEON Bulk Request Template (.xlsx).');
    } catch {
      notifyError('Failed to download request template.');
    }
  };

  const runPreview = async (file, combineDuplicates = false) => {
    if (!file) return;
    const nameLower = file.name.toLowerCase();
    if (!nameLower.endsWith('.xlsx') && !nameLower.endsWith('.csv')) {
      notifyError('Unsupported file extension. Please upload a valid .xlsx or .csv file.');
      return;
    }

    setParsing(true);
    try {
      const res = await requestService.previewBulkRequestUpload(file, combineDuplicates);
      if (res.success) {
        setSelectedFile(file);
        setPreviewData(res);
        setRows(res.rows || []);
      }
    } catch (err) {
      notifyError(err.response?.data?.message || 'Failed to read or validate uploaded file.');
    } finally {
      setParsing(false);
    }
  };

  const handleFileChange = (e) => {
    const file = e.target.files?.[0];
    if (file) {
      runPreview(file, false);
    }
    e.target.value = '';
  };

  const handleDrop = (e) => {
    e.preventDefault();
    const file = e.dataTransfer.files?.[0];
    if (file) {
      runPreview(file, false);
    }
  };

  const handleRemoveRow = (idx) => {
    setRows((prev) => prev.filter((_, i) => i !== idx));
  };

  const handleDownloadReport = async () => {
    if (rows.length === 0 || downloadingReport) return;
    setDownloadingReport(true);
    try {
      const blob = await requestService.downloadValidationReport({
        rows,
        uploadedFilename: previewData?.uploadedFilename || selectedFile?.name || 'bulk_request',
      });
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'Bulk_Request_Validation_Report.xlsx';
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.URL.revokeObjectURL(url);
      notifySuccess('Validation report downloaded.');
    } catch {
      notifyError('Failed to generate validation report.');
    } finally {
      setDownloadingReport(false);
    }
  };

  const summary = computeClientSummary(rows);
  const submittableRows = rows.filter((r) => r.canSubmit);
  const excludedRows = rows.filter((r) => !r.canSubmit);

  const handleConfirmSubmit = async (e) => {
    e.preventDefault();
    if (submitLockRef.current || submitting) return;

    if (submittableRows.length === 0) {
      notifyError('No valid available components to submit. Please remove errors or fix your file.');
      return;
    }

    if (previewData?.hasDuplicates && summary.duplicateRowCount > 0) {
      notifyError('Resolve or combine duplicate Part Numbers before submitting.');
      return;
    }

    if (!requiredDate) {
      notifyError('Please select a Required Date.');
      return;
    }

    submitLockRef.current = true;
    setSubmitting(true);
    try {
      const payload = {
        uploadedFilename: previewData?.uploadedFilename || selectedFile?.name || 'bulk_upload.xlsx',
        requiredDate,
        purpose: purpose.trim(),
        items: submittableRows.map((r) => ({
          inventoryRecordId: r.inventoryRecordId,
          requestedQuantity: r.requiredQuantity,
          purpose: r.purpose || '',
        })),
      };

      const res = await requestService.confirmBulkRequestUpload(payload);
      if (res.success) {
        notifySuccess(res.message);
        onSuccess?.(res.request);
        onClose();
      }
    } catch (err) {
      notifyError(err.response?.data?.message || 'Failed to submit bulk request.');
      if (selectedFile) {
        runPreview(selectedFile, previewData?.combineDuplicates || false);
      }
    } finally {
      submitLockRef.current = false;
      setSubmitting(false);
    }
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title="Upload Bulk Component Request (.xlsx / .csv)"
      maxWidth="max-w-5xl"
    >
      <div className="space-y-4 text-xs">
        {/* Step 1: File Dropzone (when no preview yet) */}
        {!previewData ? (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3 bg-gray-50 p-3.5 rounded-xl border border-gray-200">
              <div className="flex items-center gap-2">
                <span className="font-bold text-[#20252B]">Requesting Team:</span>
                <TeamBadge team={user?.team || user?.role} />
                <span className="text-gray-500">Checked exclusively against live FLA Central Inventory.</span>
              </div>
              <button
                type="button"
                onClick={handleDownloadSample}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold text-[#20252B] bg-white hover:bg-gray-100 border border-gray-300 shadow-2xs"
              >
                <Download className="w-3.5 h-3.5 text-[#F58220]" />
                Download Sample Request Template
              </button>
            </div>

            <div
              onDragOver={(e) => e.preventDefault()}
              onDrop={handleDrop}
              onClick={() => fileInputRef.current?.click()}
              className="border-2 border-dashed border-gray-300 hover:border-[#F58220] rounded-2xl p-10 text-center cursor-pointer transition-colors bg-gray-50/50 hover:bg-orange-50/20"
            >
              <input
                ref={fileInputRef}
                type="file"
                accept=".xlsx,.csv"
                onChange={handleFileChange}
                className="hidden"
              />
              <FileSpreadsheet className="w-12 h-12 text-[#F58220] mx-auto mb-3" />
              <div className="text-sm font-bold text-[#20252B]">
                {parsing ? 'Reading & checking FLA Central availability...' : 'Click or Drag & Drop Request File (.xlsx or .csv)'}
              </div>
              <p className="text-gray-500 mt-1">
                Required columns: <strong>Part Number</strong> and <strong>Required Quantity</strong> (optional: S.No, MPN, Purpose / Remarks)
              </p>
              <button
                type="button"
                disabled={parsing}
                className="mt-4 inline-flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-bold text-white bg-[#F58220] hover:bg-[#DF7215] shadow-xs"
              >
                <Upload className="w-4 h-4" />
                {parsing ? 'Processing File...' : 'Select .xlsx or .csv File'}
              </button>
            </div>
          </div>
        ) : (
          /* Step 2: Availability & Threshold Preview + Confirmation Screen */
          <form onSubmit={handleConfirmSubmit} className="space-y-4">
            {/* Uploaded File Bar */}
            <div className="flex flex-wrap items-center justify-between gap-2 bg-gray-50 px-4 py-2.5 rounded-xl border border-gray-200">
              <div className="flex items-center gap-2">
                <FileSpreadsheet className="w-4 h-4 text-[#F58220]" />
                <span className="font-bold text-[#20252B]">{previewData.uploadedFilename}</span>
                <TeamBadge team={user?.team || user?.role} />
              </div>
              <div className="flex items-center gap-2">
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".xlsx,.csv"
                  onChange={handleFileChange}
                  className="hidden"
                />
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-bold bg-white border border-gray-300 text-gray-700 hover:bg-gray-100"
                >
                  <RefreshCw className="w-3 h-3" />
                  Upload Different File
                </button>
              </div>
            </div>

            {/* Validation Summary Cards */}
            <div className="grid grid-cols-2 sm:grid-cols-6 gap-2.5 text-center">
              <div className="p-2.5 rounded-xl bg-gray-50 border border-gray-200">
                <div className="text-[10px] font-bold uppercase text-gray-400">Total File Rows</div>
                <div className="text-lg font-black text-[#20252B]">{summary.totalRows}</div>
              </div>
              <div className="p-2.5 rounded-xl bg-emerald-50 border border-emerald-200">
                <div className="text-[10px] font-bold uppercase text-emerald-700">Valid Items</div>
                <div className="text-lg font-black text-emerald-800">{summary.validCount}</div>
              </div>
              <div className="p-2.5 rounded-xl bg-amber-50 border border-amber-200">
                <div className="text-[10px] font-bold uppercase text-amber-700">Threshold Warn</div>
                <div className="text-lg font-black text-amber-800">{summary.warningCount}</div>
              </div>
              <div className="p-2.5 rounded-xl bg-rose-50 border border-rose-200">
                <div className="text-[10px] font-bold uppercase text-rose-700">Insufficient / OOS</div>
                <div className="text-lg font-black text-rose-800">
                  {summary.insufficientCount + summary.outOfStockCount}
                </div>
              </div>
              <div className="p-2.5 rounded-xl bg-gray-100 border border-gray-300">
                <div className="text-[10px] font-bold uppercase text-gray-600">Not Found / Inv</div>
                <div className="text-lg font-black text-gray-800">
                  {summary.notFoundCount + summary.invalidRowCount + summary.duplicateRowCount}
                </div>
              </div>
              <div className="p-2.5 rounded-xl bg-[#FFF3E8] border border-[#F58220]/30">
                <div className="text-[10px] font-bold uppercase text-[#C96311]">Valid Total Qty</div>
                <div className="text-lg font-black text-[#F58220]">{summary.totalValidQuantity}</div>
              </div>
            </div>

            {/* Duplicate Warning & Explicit Combine Banner */}
            {previewData.hasDuplicates && summary.duplicateRowCount > 0 && (
              <div className="bg-orange-50 border border-orange-300 rounded-xl p-3.5 flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-start gap-2.5 text-orange-950">
                  <AlertTriangle className="w-5 h-5 text-[#F58220] shrink-0 mt-0.5" />
                  <div>
                    <div className="font-bold">Duplicate Part Numbers Detected</div>
                    <div className="text-[11px] text-orange-900 mt-0.5">
                      Duplicate entries ({previewData.duplicatePartNumbers.map((d) => `${d.partNumber} [rows ${d.rowNumbers.join(', ')}]`).join('; ')}) cannot be submitted twice. Remove/fix the file or combine their quantities to recalculate FLA stock availability.
                    </div>
                  </div>
                </div>
                <button
                  type="button"
                  disabled={parsing}
                  onClick={() => runPreview(selectedFile, true)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold text-white bg-[#F58220] hover:bg-[#DF7215]"
                >
                  <GitMerge className="w-3.5 h-3.5" />
                  Combine Duplicate Quantities
                </button>
              </div>
            )}

            {/* Preview Table */}
            <div className="border border-gray-200 rounded-xl overflow-x-auto max-h-80">
              <table className="w-full text-left text-xs whitespace-nowrap">
                <thead className="bg-gray-50 border-b border-gray-200 text-gray-600 font-bold uppercase tracking-wider text-[10px] sticky top-0">
                  <tr>
                    <th className="py-2.5 px-3">Row</th>
                    <th className="py-2.5 px-3">Part Number</th>
                    <th className="py-2.5 px-3 text-right">Required Qty</th>
                    <th className="py-2.5 px-3 text-right">FLA Available</th>
                    <th className="py-2.5 px-3 text-right">Min Threshold</th>
                    <th className="py-2.5 px-3 text-right">Remaining After</th>
                    <th className="py-2.5 px-3 text-center">Result</th>
                    <th className="py-2.5 px-3">Details / Threshold Warning</th>
                    <th className="py-2.5 px-3 text-center">Remove</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100">
                  {rows.length === 0 ? (
                    <tr>
                      <td colSpan={9} className="py-6 text-center text-gray-500">
                        All preview rows removed. Upload another file or cancel.
                      </td>
                    </tr>
                  ) : (
                    rows.map((r, idx) => (
                      <tr
                        key={`${r.rowNumber}-${r.partNumber}-${idx}`}
                        className={
                          r.status === 'LOW_STOCK_WARNING'
                            ? 'bg-amber-50/40'
                            : !r.canSubmit
                              ? 'bg-rose-50/40'
                              : 'hover:bg-gray-50/60'
                        }
                      >
                        <td className="py-2 px-3 font-mono text-gray-500">{r.rowNumber}</td>
                        <td className="py-2 px-3">
                          <div className="font-bold text-[#20252B]">{r.partNumber}</div>
                          {r.mpn && <div className="font-mono text-[10px] text-gray-500">{r.mpn}</div>}
                        </td>
                        <td className="py-2 px-3 text-right font-mono font-bold text-[#20252B]">
                          {r.requiredQuantity}
                        </td>
                        <td className="py-2 px-3 text-right font-mono font-bold">
                          {r.flaAvailable !== null && r.flaAvailable !== undefined ? r.flaAvailable : '—'}
                        </td>
                        <td className="py-2 px-3 text-right font-mono text-gray-600">
                          {r.minStockThreshold !== null && r.minStockThreshold !== undefined ? r.minStockThreshold : '—'}
                        </td>
                        <td className="py-2 px-3 text-right font-mono font-bold">
                          <span
                            className={
                              r.status === 'LOW_STOCK_WARNING'
                                ? 'text-amber-700'
                                : !r.canSubmit
                                  ? 'text-rose-600'
                                  : 'text-emerald-700'
                            }
                          >
                            {r.remainingAfterRequest !== null && r.remainingAfterRequest !== undefined
                              ? r.remainingAfterRequest
                              : '—'}
                          </span>
                        </td>
                        <td className="py-2 px-3 text-center">
                          <StatusBadge status={r.status} />
                        </td>
                        <td className="py-2 px-3 max-w-[300px] whitespace-normal text-[11px] leading-snug">
                          <span
                            className={
                              r.status === 'LOW_STOCK_WARNING'
                                ? 'text-amber-900 font-medium'
                                : !r.canSubmit
                                  ? 'text-rose-800 font-medium'
                                  : 'text-gray-600'
                            }
                          >
                            {r.message}
                          </span>
                        </td>
                        <td className="py-2 px-3 text-center">
                          <button
                            type="button"
                            onClick={() => handleRemoveRow(idx)}
                            className="p-1 text-gray-400 hover:text-rose-600 rounded"
                            title="Remove row from preview"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>

            {/* Excluded rows notice */}
            {excludedRows.length > 0 && (
              <div className="bg-rose-50 border border-rose-200 rounded-xl p-3 text-[11px] text-rose-900 flex items-start gap-2">
                <XCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
                <div>
                  <strong>{excludedRows.length} non-fulfillable row(s) excluded from submission:</strong>{' '}
                  {excludedRows.map((e) => `${e.partNumber} (${e.statusLabel})`).join(', ')}. You can remove them above, fix your file, or proceed to submit only the <strong>{submittableRows.length} valid item(s)</strong>.
                </div>
              </div>
            )}

            {/* Confirmation Inputs */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 bg-gray-50 p-4 rounded-xl border border-gray-200">
              <div>
                <label className="block text-[10px] font-bold uppercase text-gray-700 mb-1 flex items-center gap-1">
                  Required Date (IST) <span className="text-red-500">*</span>
                  <Lock className="w-3 h-3 text-gray-400" />
                </label>
                <input
                  type="date"
                  required
                  value={requiredDate}
                  readOnly
                  disabled
                  title="System-controlled IST date (read-only)"
                  className="w-full px-3 py-2 text-xs bg-gray-100 text-gray-600 border border-gray-300 rounded-lg cursor-not-allowed"
                />
              </div>
              <div>
                <label className="block text-[10px] font-bold uppercase text-gray-700 mb-1">
                  Overall Request Remarks (Optional)
                </label>
                <input
                  type="text"
                  value={purpose}
                  onChange={(e) => setPurpose(e.target.value)}
                  placeholder="e.g. BOM upload for December proto harness build..."
                  className="w-full px-3 py-2 text-xs bg-white border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#F58220]"
                />
              </div>

              {summary.warningCount > 0 && (
                <div className="sm:col-span-2 flex items-center gap-2 pt-1 text-amber-900 text-[11px]">
                  <input
                    id="confirmThreshWarn"
                    type="checkbox"
                    checked={confirmAck}
                    onChange={(e) => setConfirmAck(e.target.checked)}
                    className="w-4 h-4 accent-[#F58220] rounded"
                  />
                  <label htmlFor="confirmThreshWarn" className="font-semibold cursor-pointer">
                    I acknowledge the {summary.warningCount} minimum stock threshold warning(s) above and wish to submit this request to FLA.
                  </label>
                </div>
              )}
            </div>

            {/* Footer Action Buttons */}
            <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-gray-100">
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={onClose}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 font-semibold text-gray-700 bg-gray-100 hover:bg-gray-200 rounded-lg"
                >
                  <Ban className="w-3.5 h-3.5" />
                  Cancel Upload
                </button>
                <button
                  type="button"
                  disabled={downloadingReport || rows.length === 0}
                  onClick={handleDownloadReport}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 font-bold text-[#20252B] bg-white hover:bg-gray-100 border border-gray-300 rounded-lg"
                >
                  <Download className="w-3.5 h-3.5 text-[#F58220]" />
                  {downloadingReport ? 'Downloading...' : 'Download Validation Report'}
                </button>
              </div>

              <button
                type="submit"
                disabled={
                  submitting ||
                  submittableRows.length === 0 ||
                  (previewData.hasDuplicates && summary.duplicateRowCount > 0) ||
                  (summary.warningCount > 0 && !confirmAck)
                }
                className="inline-flex items-center gap-2 px-5 py-2.5 text-xs font-black text-white bg-[#F58220] hover:bg-[#DF7215] disabled:bg-gray-300 disabled:cursor-not-allowed rounded-xl shadow-xs"
              >
                <CheckCircle2 className="w-4 h-4" />
                {submitting
                  ? 'Submitting Request...'
                  : `Confirm & Submit Request (${submittableRows.length} Items · ${summary.totalValidQuantity} Units)`}
              </button>
            </div>
          </form>
        )}
      </div>
    </Modal>
  );
}
