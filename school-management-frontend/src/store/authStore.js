import { create } from 'zustand'
import { persist, createJSONStorage } from 'zustand/middleware'

const NAME = 'auth-store'

const readSid = (raw) => {
  try { return JSON.parse(raw)?.state?.sessionId ?? null } catch { return null }
}

// Where a sign-in is kept:
//  - a normal sign-in lives in sessionStorage: it belongs to THIS tab only, so two tabs can be two different users
//  - "keep me signed in" lives in localStorage: it survives closing the browser and is shared by tabs
// A tab always prefers its own session over the shared one.
const sessionAwareStorage = {
  getItem: (name) => sessionStorage.getItem(name) ?? localStorage.getItem(name),
  setItem: (name, value) => {
    let keep = false
    try { keep = !!JSON.parse(value)?.state?.keepSignedIn } catch { /* ignore */ }
    const target = keep ? localStorage : sessionStorage
    const other  = keep ? sessionStorage : localStorage
    target.setItem(name, value)
    // the same session moved (the keep-signed-in choice changed): drop the old copy, never someone else's session
    const old = other.getItem(name)
    if (old && readSid(old) === readSid(value)) other.removeItem(name)
  },
  removeItem: (name) => { sessionStorage.removeItem(name); localStorage.removeItem(name) },
}

export const useAuthStore = create(
  persist(
    (set, get) => ({
      user:         null,
      accessToken:  null,
      refreshToken: null,
      sessionId:    null,
      keepSignedIn: false,
      roles:        [],
      permissions:  [],
      schoolId:     null,

      // Callers that only update the user (e.g. a new avatar) can omit the token fields: they are kept
      setAuth: ({ user, access_token, refresh_token, session_id, roles, keep_signed_in }) =>
        set((s) => ({
          user,
          accessToken:  access_token ?? s.accessToken,
          refreshToken: refresh_token ?? s.refreshToken,
          sessionId:    session_id ?? s.sessionId,
          keepSignedIn: keep_signed_in ?? s.keepSignedIn,
          roles:        roles || [],
          schoolId:     user?.school_id,
        })),

      setAccessToken: (token) => set({ accessToken: token }),

      // After a refresh: the new access token and (when the server rotated it) the new refresh token
      setTokens: ({ access_token, refresh_token }) =>
        set((s) => ({
          accessToken:  access_token ?? s.accessToken,
          refreshToken: refresh_token ?? s.refreshToken,
        })),

      setPermissions: (permissions) => set({ permissions }),

      logout: () => {
        // remove this session from wherever it is stored, but never another user's session
        const sid = get().sessionId
        ;[sessionStorage, localStorage].forEach((store) => {
          const raw = store.getItem(NAME)
          if (raw && readSid(raw) === sid) store.removeItem(NAME)
        })
        set({ user: null, accessToken: null, refreshToken: null, sessionId: null, keepSignedIn: false, roles: [], permissions: [], schoolId: null })
      },

      hasRole:       (role)       => get().roles.includes(role),
      hasPermission: (permission) => get().permissions.includes(permission) || get().permissions.includes('super_admin'),
      isSuperAdmin:  ()           => get().roles.includes('super_admin'),
      isAdmin:       ()           => get().roles.includes('admin') || get().roles.includes('super_admin'),
      isTeacher:     ()           => get().roles.includes('teacher'),
      isStudent:     ()           => get().roles.includes('student'),
      isParent:      ()           => get().roles.includes('parent'),
    }),
    {
      name:    NAME,
      storage: createJSONStorage(() => sessionAwareStorage),
      partialize: (state) => ({
        user:         state.user,
        accessToken:  state.accessToken,
        refreshToken: state.refreshToken,
        sessionId:    state.sessionId,
        keepSignedIn: state.keepSignedIn,
        roles:        state.roles,
        schoolId:     state.schoolId,
      }),
    }
  )
)
