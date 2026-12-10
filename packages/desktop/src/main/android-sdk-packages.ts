export function isAllowedAndroidSdkPackage(value: string): boolean {
  return (
    value === "platform-tools" ||
    value === "emulator" ||
    /^platforms;android-\d{2,3}$/.test(value) ||
    /^system-images;android-\d{2,3};(google_apis|google_apis_playstore);(x86_64|arm64-v8a)$/.test(value)
  )
}

export function parseInstalledAndroidSdkPackages(output: string) {
  return [
    ...new Set(
      output.split(/\r?\n/).flatMap((line) => {
        const packageName = line.split("|")[0]?.trim()
        return packageName && isAllowedAndroidSdkPackage(packageName) ? [packageName] : []
      }),
    ),
  ]
}

export function parseAvailableAndroidSdkPackages(output: string) {
  let inAvailablePackages = false
  const packages = output.split(/\r?\n/).flatMap((line) => {
    const heading = line.trim().toLowerCase()
    if (heading.startsWith("available packages:")) {
      inAvailablePackages = true
      return []
    }
    if (heading.startsWith("installed packages:") || heading.startsWith("available updates:")) {
      inAvailablePackages = false
      return []
    }
    if (!inAvailablePackages) return []
    const packageName = line.split("|")[0]?.trim()
    return packageName && isAllowedAndroidSdkPackage(packageName) ? [packageName] : []
  })
  return [...new Set(packages)]
}
