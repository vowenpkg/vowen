let admittedWork = 0
let maintenanceFence = false
let admissionEpoch = 0

export function admittedBrowserWorkCount(): number {
  return admittedWork
}

export function closeBrowserBridgeAdmission(): number {
  admissionEpoch += 1
  maintenanceFence = true
  return admissionEpoch
}

export function browserBridgeAdmissionEpoch(): number {
  return admissionEpoch
}

export function openBrowserBridgeAdmission(
  options: { epoch?: number | undefined } = {},
): boolean {
  const { epoch } = options
  if (epoch !== undefined && epoch !== admissionEpoch) {
    return false
  }
  maintenanceFence = false
  admissionEpoch += 1
  return true
}

export function browserBridgeAdmissionEpochIsCurrent(epoch: number): boolean {
  return epoch === admissionEpoch
}

export function browserBridgeAdmissionClosed(): boolean {
  return maintenanceFence
}

export function admitBrowserBridgeWork(): () => void {
  if (maintenanceFence) {
    throw new Error('BROWSER_MAINTENANCE_FENCED')
  }
  admittedWork += 1
  let released = false
  return () => {
    if (!released) {
      released = true
      admittedWork -= 1
    }
  }
}
