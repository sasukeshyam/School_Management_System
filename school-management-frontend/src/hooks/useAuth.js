import { useMutation, useQuery } from '@tanstack/react-query'
import { useNavigate } from 'react-router-dom'
import { authAPI } from '@/api'
import { useAuthStore } from '@/store/authStore'
import { toast } from '@/hooks/useToast'

export const useLogin = () => {
  const setAuth  = useAuthStore(s => s.setAuth)
  const navigate = useNavigate()

  return useMutation({
    mutationFn: authAPI.login,
    onSuccess: ({ data }, variables) => {
      setAuth({ ...data.data, keep_signed_in: !!variables?.keep_signed_in })
      const roles = data.data.roles || []
      toast.success('Welcome back!')

      // Student / Parent → student portal
      if (roles.includes('student') || roles.includes('parent')) {
        navigate('/student', { replace: true })
        return
      }

      // Everyone else (super_admin, admin, teacher, accountant, librarian)
      // → school dashboard
      navigate('/dashboard', { replace: true })
    },
    onError: (err) => {
      toast.error(err.response?.data?.message || 'Login failed. Check school ID, email or admission number, and password.')
    },
  })
}

export const useLogout = () => {
  const logout   = useAuthStore(s => s.logout)
  const navigate = useNavigate()
  return useMutation({
    mutationFn: authAPI.logout,
    onSettled: () => {
      logout()
      navigate('/login', { replace: true })
    },
  })
}

export const useMe = () => {
  const token = useAuthStore(s => s.accessToken)
  return useQuery({
    queryKey: ['me'],
    queryFn:  () => authAPI.me().then(r => r.data.data.user),
    enabled:  !!token,
  })
}
