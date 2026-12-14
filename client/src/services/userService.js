import api from './api';

export const userService = {
  async getUsers() {
    const response = await api.get('/users');
    return response.data;
  },

  async updateUser(id, data) {
    const response = await api.patch(`/users/${id}`, data);
    return response.data;
  },
};
