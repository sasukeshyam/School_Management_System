import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { Monitor, Smartphone, LogOut } from 'lucide-react'
import api from '@/api/axios'
import { Button } from '@/components/ui/Button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/index.jsx'
import { fDateTime } from '@/utils/format'
import { useAuthStore } from '@/store/authStore'
import { toast } from '@/hooks/useToast'
import { cn } from '@/utils/cn'

// "Devices & sessions": where this account is signed in, with a button to end any of them
export const SessionsTab = () => {
  const qc = useQueryClient()
  const { data, isLoading, isError, error, refetch } = useQuery({
    queryKey: ['my-sessions'],
    queryFn:  () => api.get('/auth/sessions').then((r) => r.data.data),
  })

  const revoke = useMutation({
    mutationFn: (id) => api.delete(`/auth/sessions/${id}`),
    onSuccess:  () => { toast.success('Device signed out'); qc.invalidateQueries({ queryKey: ['my-sessions'] }) },
    onError:    (e) => toast.error(e.response?.data?.message || 'Could not sign that device out'),
  })

  const signOutEverywhere = async () => {
    if (!window.confirm('Sign out on every device, including this one?')) return
    try {
      await api.post('/auth/logout-all')
    } catch { /* the session may already be gone: sign out here anyway */ }
    const roles = useAuthStore.getState().roles
    useAuthStore.getState().logout()
    window.location.href = roles.includes('master') ? '/master' : '/login'
  }

  const sessions = data || []

  return (
    <div className="space-y-5">
      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <CardTitle>Devices &amp; sessions</CardTitle>
            <Button variant="outline" size="sm" onClick={signOutEverywhere} className="border-destructive/40 text-destructive">
              <LogOut className="h-4 w-4" /> Sign out everywhere
            </Button>
          </div>
        </CardHeader>
        <CardContent className="space-y-3">
          <p className="text-xs text-muted-foreground">
            These are the places your account is signed in right now. If you see one you don't recognise, sign it out and change your password.
          </p>

          {isLoading ? (
            <p className="py-6 text-center text-sm text-muted-foreground">Loading…</p>
          ) : isError ? (
            <div className="space-y-3 rounded-xl border border-destructive/30 bg-destructive/5 p-6 text-center">
              <p className="text-sm text-destructive">
                {error?.response?.data?.message || error?.message || 'Could not load your devices'}
                {error?.response?.status ? ` (error ${error.response.status})` : ''}
              </p>
              <Button variant="outline" size="sm" onClick={() => refetch()}>Try again</Button>
            </div>
          ) : sessions.length === 0 ? (
            <p className="py-6 text-center text-sm text-muted-foreground">No active sessions.</p>
          ) : (
            <div className="space-y-2">
              {sessions.map((s) => {
                const Icon = /iOS|Android/.test(s.device) ? Smartphone : Monitor
                return (
                  <div key={s._id} className={cn('flex items-center gap-3 rounded-xl border p-3', s.current ? 'border-primary/40 bg-primary/5' : 'border-border')}>
                    <Icon className="h-5 w-5 shrink-0 text-muted-foreground" />
                    <div className="min-w-0 flex-1">
                      <p className="text-sm font-medium">
                        {s.device}
                        {s.current && <span className="ml-2 rounded-md bg-primary/10 px-1.5 py-0.5 text-[10px] font-semibold text-primary">This device</span>}
                        {s.persistent && <span className="ml-2 rounded-md bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">Keep me signed in</span>}
                      </p>
                      <p className="text-xs text-muted-foreground">
                        {s.ip ? `${s.ip} · ` : ''}last active {fDateTime(s.last_used_at)} · signed in {fDateTime(s.created_at)}
                      </p>
                    </div>
                    {!s.current && (
                      <Button size="sm" variant="ghost" disabled={revoke.isPending} onClick={() => revoke.mutate(s._id)}>Sign out</Button>
                    )}
                  </div>
                )
              })}
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  )
}
