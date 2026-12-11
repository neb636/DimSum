import { useEffect, useState } from "react";
import { create } from "zustand";
import type { ServiceState, TaskRequester } from "../../../shared/task-types";
import { services } from "../../core/services";

/**
 * Services as this window last heard of them, by folder and id. They run in the main process; a window holds them
 * with leases, which end when it releases them or reloads.
 */
export const useServices = create<{ services: Record<string, ServiceState> }>(() => ({ services: {} }));

export const serviceKey = (root: string, serviceId: string) => `${root}\0${serviceId}`;

/** A service changed (from a task event). */
export function updateService(service: ServiceState): void {
  const key = serviceKey(service.root, service.serviceId);
  const previous = useServices.getState().services[key];
  if (previous && JSON.stringify(previous) === JSON.stringify(service)) return;
  useServices.setState((state) => ({ services: { ...state.services, [key]: service } }));
  services.events.emit("service.state", { service });
}

/** Loads the services main already runs (after a reload). Events that arrived meanwhile are newer. */
export function loadServices(): void {
  void window.workbench.services.list().then((list) => {
    useServices.setState((state) => ({ services: { ...Object.fromEntries(list.map((service) => [serviceKey(service.root, service.serviceId), service])), ...state.services } }));
  }).catch((error: unknown) => console.warn("Couldn't list services:", error));
}

/** Holds a service until the returned function is called. `onError` hears why it couldn't be held. */
export function holdService(root: string, serviceId: string, startedBy: TaskRequester, onError?: (error: unknown) => void): () => void {
  let released = false;
  let leaseId: string | undefined;
  void window.workbench.services.acquire(root, serviceId, startedBy).then((lease) => {
    leaseId = lease.leaseId;
    updateService(lease.service);
    if (released) void window.workbench.services.release(lease.leaseId);
  }, (error: unknown) => { if (!released) onError?.(error); });
  return () => {
    if (released) return;
    released = true;
    if (leaseId) void window.workbench.services.release(leaseId).catch(() => undefined);
  };
}

/** Acquires the service while mounted; its state, and why it couldn't be held. */
export function useHeldService(root: string | undefined, serviceId: string | undefined, startedBy: TaskRequester): { service?: ServiceState; error?: string } {
  const [error, setError] = useState<string>();
  const requester = JSON.stringify(startedBy);
  useEffect(() => {
    if (!root || !serviceId) return undefined;
    setError(undefined);
    return holdService(root, serviceId, JSON.parse(requester) as TaskRequester, (failure) => setError(failure instanceof Error ? failure.message : String(failure)));
  }, [root, serviceId, requester]);
  const service = useServices((state) => root && serviceId ? state.services[serviceKey(root, serviceId)] : undefined);
  return { service, error };
}
