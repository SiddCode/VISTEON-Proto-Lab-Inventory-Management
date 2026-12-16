import api from './api';

export const teamInventoryService = {
  async getTeamInventory(params = {}) {
    const response = await api.get('/team-inventory', { params });
    return response.data;
  },

  async getIncomingAssignedItems(params = {}) {
    const response = await api.get('/team-inventory/incoming', { params });
    return response.data;
  },

  async getConsolidatedInventory(params = {}) {
    const response = await api.get('/team-inventory/consolidated', { params });
    return response.data;
  },

  async getTeamTransfers(params = {}) {
    const response = await api.get('/team-inventory/transfers', { params });
    return response.data;
  },

  async returnToFla(data) {
    const response = await api.post('/team-inventory/return', data);
    return response.data;
  },

  async assignLocation(balanceId, data) {
    const response = await api.patch(`/team-inventory/${balanceId}/assign-location`, data);
    return response.data;
  },

  // Team Storage Location Management (Rack & Pin CRUD)
  async getTeamLocations(params = {}) {
    const response = await api.get('/team-locations', { params });
    return response.data;
  },

  async createRack(data) {
    const response = await api.post('/team-locations/racks', data);
    return response.data;
  },

  async updateRack(rackId, data) {
    const response = await api.patch(`/team-locations/racks/${rackId}`, data);
    return response.data;
  },

  async deleteRack(rackId) {
    const response = await api.delete(`/team-locations/racks/${rackId}`);
    return response.data;
  },

  async addPin(rackId, data) {
    const response = await api.post(`/team-locations/racks/${rackId}/pins`, data);
    return response.data;
  },

  async updatePin(rackId, pinId, data) {
    const response = await api.patch(`/team-locations/racks/${rackId}/pins/${pinId}`, data);
    return response.data;
  },

  async deletePin(rackId, pinId) {
    const response = await api.delete(`/team-locations/racks/${rackId}/pins/${pinId}`);
    return response.data;
  },
};
