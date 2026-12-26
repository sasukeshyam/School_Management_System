import axios from 'axios'
import { useAuthStore } from '@/store/authStore'

// VITE_API_URL is the backend address without /api/v1 (empty in development when a dev proxy is used)
const BASE = `${import.meta.env.VITE_API_URL || ''}/api/v1`

const api = axios.create({
  baseURL: BASE,
  headers: { 'Content-Type': 'application/json' },
})

// Attach access token
api.interceptors.request.use((config) => {
  const token = useAuthStore.getState().accessToken
  if (token) config.headers.Authorization = `Bearer ${token}`
  return config
})

// Gets a new access token. The refresh token is kept by this tab (or by the shared "keep me signed in"
// session) and is replaced by a new one each time it is used.
const refreshSession = async () => {
  // another tab sharing a "keep me signed in" session may already have rotated it: read the latest
  await useAuthStore.persist.rehydrate()
  const { refreshToken } = useAuthStore.getState()
  if (!refreshToken) throw new Error('No refresh token')
  const { data } = await axios.post(`${BASE}/auth/refresh`, { refresh_token: refreshToken })
  const { access_token, refresh_token } = data.data
  useAuthStore.getState().setTokens({ access_token, refresh_token })
  return access_token
}

// Sign-in and refresh calls must never trigger a refresh themselves
const isAuthCall = (config) => ['/auth/login', '/auth/master-login', '/auth/refresh'].some((p) => (config?.url || '').includes(p))

let refreshPromise = null // every request that fails at the same moment shares ONE refresh

api.interceptors.response.use(
  (res) => res,
  async (error) => {
    const original = error.config
    if (error.response?.status !== 401 || !original || original._retry || isAuthCall(original)) {
      return Promise.reject(error)
    }
    original._retry = true
    try {
      refreshPromise = refreshPromise || refreshSession().finally(() => { refreshPromise = null })
      const token = await refreshPromise
      original.headers.Authorization = `Bearer ${token}`
      return api(original)
    } catch (err) {
      // the session is over: go to the right login page (read the roles BEFORE clearing them)
      const roles = useAuthStore.getState().roles
      useAuthStore.getState().logout()
      window.location.href = roles.includes('master') ? '/master' : '/login'
      return Promise.reject(err)
    }
  }
)

export default api
