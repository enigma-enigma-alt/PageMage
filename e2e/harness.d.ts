// The in-memory backend's test harness, exposed on window in the browser build.
interface Window {
  __pagemageTest?: {
    files: Map<string, Uint8Array>;
    nextOpen: string[];
    nextSave: string | null;
  };
}
