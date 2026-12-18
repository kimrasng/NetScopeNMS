import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
const mocks = vi.hoisted(() => ({ api: vi.fn(), listeners: new Map<string, () => void>(), on: vi.fn(), off: vi.fn() }));
vi.mock("@/lib/api", async importOriginal => ({ ...await importOriginal<typeof import("../lib/api")>(), api: mocks.api }));
vi.mock("@/lib/socket", () => ({ getSocket: () => ({ on: mocks.on, off: mocks.off }) }));
import { useApi } from "../hooks/use-api";
beforeEach(() => {
  mocks.api.mockReset(); mocks.listeners.clear();
  mocks.on.mockImplementation((event: string, callback: () => void) => mocks.listeners.set(event, callback));
  mocks.off.mockImplementation((event: string) => mocks.listeners.delete(event));
});
afterEach(() => cleanup());
describe("Monitoring fetch lifecycle", () => {
  it("fetches when filters or pagination change", async () => {
    mocks.api.mockResolvedValue({ page: 1 });
    const { result, rerender } = renderHook(({ page }) => useApi<{page:number}>("/api/devices", { page }), { initialProps: { page: 1 } });
    await waitFor(() => expect(result.current.data?.page).toBe(1));
    mocks.api.mockResolvedValue({ page: 2 }); rerender({ page: 2 });
    await waitFor(() => expect(result.current.data?.page).toBe(2));
    expect(mocks.api.mock.calls[1][1].params).toEqual({ page: 2 });
  });
  it("does not refetch for equivalent parameter object order", async () => {
    mocks.api.mockResolvedValue({ ok: true });
    const { rerender } = renderHook(({ reverse }) => useApi("/api/devices", reverse ? { page: 1, limit: 20 } : { limit: 20, page: 1 }), { initialProps: { reverse: false } });
    await waitFor(() => expect(mocks.api).toHaveBeenCalledOnce()); rerender({ reverse: true });
    expect(mocks.api).toHaveBeenCalledOnce();
  });
  it("ignores a late result from an obsolete request", async () => {
    let resolveFirst: (value: { page: number }) => void = () => {};
    mocks.api.mockImplementationOnce(() => new Promise<{page:number}>(resolve => { resolveFirst = resolve; })).mockResolvedValue({ page: 2 });
    const { result, rerender } = renderHook(({ page }) => useApi<{page:number}>("/api/devices", { page }), { initialProps: { page: 1 } });
    rerender({ page: 2 }); await waitFor(() => expect(result.current.data?.page).toBe(2));
    await act(async () => { resolveFirst({ page: 1 }); });
    expect(result.current.data?.page).toBe(2);
    expect(mocks.api.mock.calls[0][1].signal.aborted).toBe(true);
  });
  it("updates visible data after monitoring socket events", async () => {
    mocks.api.mockResolvedValue({ status: "up" });
    const { result, unmount } = renderHook(() => useApi<{status:string}>("/api/devices"));
    await waitFor(() => expect(result.current.data?.status).toBe("up"));
    mocks.api.mockResolvedValue({ status: "warning" });
    await act(async () => { mocks.listeners.get("device:updated")?.(); });
    await waitFor(() => expect(result.current.data?.status).toBe("warning"));
    unmount(); expect(mocks.listeners.size).toBe(0);
  });
  it("reports loading only for the initial load", async () => {
    mocks.api.mockResolvedValue({ n: 1 });
    const { result } = renderHook(() => useApi<{n:number}>("/api/devices"));
    expect(result.current.loading).toBe(true);
    await waitFor(() => expect(result.current.data?.n).toBe(1));
    expect(result.current.loading).toBe(false);
  });
  it("keeps data and loading false during a background refetch", async () => {
    let resolveSecond: (value: { n: number }) => void = () => {};
    mocks.api.mockResolvedValueOnce({ n: 1 }).mockImplementationOnce(() => new Promise<{n:number}>(resolve => { resolveSecond = resolve; }));
    const { result } = renderHook(() => useApi<{n:number}>("/api/devices"));
    await waitFor(() => expect(result.current.data?.n).toBe(1));
    act(() => { mocks.listeners.get("device:updated")?.(); });
    await waitFor(() => expect(result.current.refreshing).toBe(true));
    expect(result.current.loading).toBe(false); expect(result.current.data?.n).toBe(1);
    await act(async () => { resolveSecond({ n: 2 }); });
    expect(result.current.data?.n).toBe(2); expect(result.current.refreshing).toBe(false);
  });
  it("resets data and shows loading when the path changes", async () => {
    mocks.api.mockResolvedValueOnce({ id: "a" }).mockImplementationOnce(() => new Promise(() => {}));
    const { result, rerender } = renderHook(({ id }) => useApi<{id:string}>(`/api/devices/${id}`), { initialProps: { id: "a" } });
    await waitFor(() => expect(result.current.data?.id).toBe("a"));
    rerender({ id: "b" });
    await waitFor(() => expect(result.current.data).toBeNull());
    expect(result.current.loading).toBe(true);
  });
  it("keeps stale data on a background error and surfaces the error without data", async () => {
    mocks.api.mockResolvedValueOnce({ count: 3 }).mockRejectedValueOnce(new Error("Offline")).mockResolvedValue({ count: 4 });
    const { result } = renderHook(() => useApi<{count:number}>("/api/devices"));
    await waitFor(() => expect(result.current.data?.count).toBe(3));
    await act(async () => { await result.current.refetch(); });
    expect(result.current.data?.count).toBe(3); expect(result.current.error).toBeNull(); expect(result.current.refreshing).toBe(false);
    await act(async () => { await result.current.refetch(); });
    expect(result.current.data?.count).toBe(4);
  });
  it("shows the error when the initial load fails", async () => {
    mocks.api.mockRejectedValueOnce(new Error("Offline")).mockResolvedValue({ count: 4 });
    const { result } = renderHook(() => useApi<{count:number}>("/api/devices"));
    await waitFor(() => expect(result.current.error).toBe("Request failed"));
    expect(result.current.data).toBeNull();
    await act(async () => { await result.current.refetch(); });
    expect(result.current.data?.count).toBe(4); expect(result.current.error).toBeNull();
  });
});
