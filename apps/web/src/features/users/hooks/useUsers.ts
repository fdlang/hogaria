/**
 * Users hooks — list + mutations.
 * Kept on the generic primitives so the pattern stays uniform.
 */

import { UsersApi, UserDTO } from "../api/users.api";
import { useResource, useMutation } from "@/shared/hooks/useResource";

export function useUsers(api: UsersApi, role?: UserDTO["rol"], enabled = true) {
  return useResource<UserDTO[]>(signal => enabled ? api.list(role, signal) : Promise.resolve([]), [api, role, enabled]);
}

export function useUserPage(api: UsersApi, page: number, search: string, role: UserDTO["rol"] | "all", status: string) {
  return useResource(signal => api.page({ page, search, role, status }, signal), [api, page, search, role, status]);
}

export function useUserMutations(api: UsersApi) {
  const remove = useMutation((id: number) => api.delete(id));
  return { remove };
}
