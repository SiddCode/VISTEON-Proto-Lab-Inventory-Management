import api from './api';

export const availabilityService = {
  async checkAvailability(params = {}) {
    const response = await api.get('/availability', { params });
    return response.data;
  },
};
