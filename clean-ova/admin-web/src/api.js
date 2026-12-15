import axios from 'axios';

export const API_URL = import.meta.env?.VITE_API_URL || 'http://localhost:5000/api';
export const HEALTH_URL = API_URL.replace(/\/api\/?$/, '') + '/health';
export const api = axios.create({ baseURL: API_URL, timeout: 30000 });
export const errorText = error => error?.response?.data?.error || error?.message || 'Something went wrong';
