// Shared Tailwind CSS classes for Excel-style frozen columns (Part Number + Actions)
// and frozen table header rows across all wide data tables.

export const TABLE_SCROLL_CONTAINER = 'overflow-auto max-h-[68vh] relative';
export const MODAL_TABLE_SCROLL_CONTAINER =
  'border border-gray-200 rounded-xl overflow-auto max-h-[52vh] relative';

export const TH_FROZEN_PART =
  'sticky top-0 left-0 z-40 w-[132px] min-w-[132px] max-w-[132px] sm:w-[172px] sm:min-w-[172px] sm:max-w-[172px] bg-gray-50 border-b border-gray-200 shadow-[inset_-1px_0_0_#E5E7EB]';

export const TH_FROZEN_PART_ONLY =
  'sticky top-0 left-0 z-40 w-[132px] min-w-[132px] max-w-[132px] sm:w-[172px] sm:min-w-[172px] sm:max-w-[172px] bg-gray-50 border-b border-gray-200 shadow-[inset_-1px_0_0_#E5E7EB,4px_0_8px_-4px_rgba(0,0,0,0.08)]';

export const TH_FROZEN_ACTIONS =
  'sticky top-0 left-[132px] sm:left-[172px] z-40 bg-gray-50 border-b border-gray-200 shadow-[inset_-1px_0_0_#E5E7EB,4px_0_8px_-4px_rgba(0,0,0,0.08)]';

export const TH_STICKY_TOP =
  'sticky top-0 z-30 bg-gray-50 border-b border-gray-200';

export const TD_FROZEN_PART =
  'sticky left-0 z-20 w-[132px] min-w-[132px] max-w-[132px] sm:w-[172px] sm:min-w-[172px] sm:max-w-[172px] overflow-hidden shadow-[inset_-1px_0_0_#E5E7EB]';

export const TD_FROZEN_PART_ONLY =
  'sticky left-0 z-20 w-[132px] min-w-[132px] max-w-[132px] sm:w-[172px] sm:min-w-[172px] sm:max-w-[172px] overflow-hidden shadow-[inset_-1px_0_0_#E5E7EB,4px_0_8px_-4px_rgba(0,0,0,0.08)]';

export const TD_FROZEN_ACTIONS =
  'sticky left-[132px] sm:left-[172px] z-20 shadow-[inset_-1px_0_0_#E5E7EB,4px_0_8px_-4px_rgba(0,0,0,0.08)]';

export const TH_FROZEN_ACTIONS_RIGHT =
  'sticky top-0 right-0 z-40 bg-gray-50 border-b border-gray-200 shadow-[inset_1px_0_0_#E5E7EB,-4px_0_8px_-4px_rgba(0,0,0,0.08)]';

export const TD_FROZEN_ACTIONS_RIGHT =
  'sticky right-0 z-20 shadow-[inset_1px_0_0_#E5E7EB,-4px_0_8px_-4px_rgba(0,0,0,0.08)]';
