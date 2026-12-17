import api from './api';

export const requestService = {
  async createRequest(data) {
    const response = await api.post('/requests', data);
    return response.data;
  },

  async createBulkRequest(data) {
    const response = await api.post('/requests/bulk', data);
    return response.data;
  },

  async decideRequestItem(id, itemId, data) {
    const response = await api.patch(`/requests/${id}/items/${itemId}/decision`, data);
    return response.data;
  },

  async getRequests(params = {}) {
    const response = await api.get('/requests', { params });
    return response.data;
  },

  async getRequestById(id) {
    const response = await api.get(`/requests/${id}`);
    return response.data;
  },

  async acceptRequest(id, data = {}) {
    const response = await api.patch(`/requests/${id}/accept`, data);
    return response.data;
  },

  async rejectRequest(id, data) {
    const response = await api.patch(`/requests/${id}/reject`, data);
    return response.data;
  },

  async issueRequestComponents(id, data) {
    const response = await api.post(`/requests/${id}/issue`, data);
    return response.data;
  },

  async cancelRequest(id, data = {}) {
    const response = await api.patch(`/requests/${id}/cancel`, data);
    return response.data;
  },

  async downloadSampleRequestTemplate() {
    const response = await api.get('/requests/upload/sample', {
      responseType: 'blob',
    });
    return response.data;
  },

  async previewBulkRequestUpload(file, combineDuplicates = false) {
    const formData = new FormData();
    formData.append('file', file);
    formData.append('combineDuplicates', combineDuplicates ? 'true' : 'false');
    const response = await api.post('/requests/upload/preview', formData, {
      headers: { 'Content-Type': 'multipart/form-data' },
    });
    return response.data;
  },

  async confirmBulkRequestUpload(data) {
    const response = await api.post('/requests/upload/confirm', data);
    return response.data;
  },

  async downloadValidationReport(data) {
    const response = await api.post('/requests/upload/report', data, {
      responseType: 'blob',
    });
    return response.data;
  },
};
