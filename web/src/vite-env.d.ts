/// <reference types="vite/client" />
interface ImportMetaEnv {
  /** of the backend of wealth-sync; none: no sync */
  readonly VITE_SYNC_API_URL?: string;
}
