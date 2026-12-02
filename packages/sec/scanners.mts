export const SECURITY_SCANNER_PACKAGES = Object.freeze([
  '@vowen/aube-security-scanner',
  '@vowen/bun-security-scanner',
  '@vowen/core-security-scanner',
])

export {
  createPurlMalwareClient,
  createSecurityScanner,
  npmPackagePurl,
} from '@vowen/core-security-scanner'
