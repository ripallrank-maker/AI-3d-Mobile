import { requireOptionalNativeModule } from 'expo';

interface ArScanModule {
  /** Opens the full-screen scanner. Gives the mesh as JSON for POST /api/scan, or null when the person cancels. */
  scan(): Promise<string | null>;
}

/** Null where there is no such module: web and iOS. */
export const ArScan = requireOptionalNativeModule<ArScanModule>('ArScan');
