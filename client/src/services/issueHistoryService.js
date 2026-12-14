import api from './api';

export const issueHistoryService = {
  async getIssueHistory(params = {}) {
    const response = await api.get('/issue-history', { params });
    return response.data;
  },

  async getIssueHistoryById(id) {
    const response = await api.get(`/issue-history/${id}`);
    return response.data;
  },
};
