import axios from 'axios';
export const api = axios.create({ baseURL: process.env.EXPO_PUBLIC_API_URL || 'http://10.0.2.2:5000/api', timeout: 20000 });
export const setToken = t => { api.defaults.headers.common.Authorization = `Bearer ${t}` };
