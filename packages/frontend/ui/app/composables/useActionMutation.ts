import { errorText } from '@corral/core'
import { useMutation, type UseMutationOptions } from '@tanstack/vue-query'
import { useToast, type ToastOptions } from './useToast'

export interface ActionMutationFeedback<TData, TVars> {
  errorTitle: string
  success?: (data: TData, vars: TVars) => ToastOptions | null | undefined
}

// Wraps useMutation with standard error toast handling while preserving any
// onError / onSuccess hooks already defined by defineMutation (such as 409
// conflict invalidation).
export function useActionMutation<TData, TError = Error, TVars = void, TContext = unknown>(
  options: UseMutationOptions<TData, TError, TVars, TContext>,
  feedback: ActionMutationFeedback<TData, TVars>
) {
  const toast = useToast()
  const mutation = useMutation(options)

  async function run(vars: TVars): Promise<TData | undefined> {
    try {
      const data = await mutation.mutateAsync(vars)
      const notice = feedback.success?.(data, vars)
      if (notice) toast.add(notice)
      return data
    } catch (error) {
      toast.add({ title: feedback.errorTitle, description: errorText(error), color: 'error' })
      return undefined
    }
  }

  return Object.assign(mutation, { run })
}
