export const SECURITY_SCANNER_PACKAGES = Object.freeze([
  '@vowen/aube-security-scanner',
  '@vowen/bun-security-scanner',
  '@vowen/security-scanner-core',
])

export {
  createPurlMalwareClient,
  createSecurityScanner,
  npmPackagePurl,
} from '../security-scanner-core/index.mts'
