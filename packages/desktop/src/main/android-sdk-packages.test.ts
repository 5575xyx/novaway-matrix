import { describe, expect, it } from "bun:test"
import {
  isAllowedAndroidSdkPackage,
  parseAvailableAndroidSdkPackages,
  parseInstalledAndroidSdkPackages,
} from "./android-sdk-packages"

describe("Android SDK package catalog", () => {
  it("keeps only supported SDK package namespaces", () => {
    expect(isAllowedAndroidSdkPackage("platform-tools")).toBe(true)
    expect(isAllowedAndroidSdkPackage("platforms;android-38")).toBe(true)
    expect(isAllowedAndroidSdkPackage("system-images;android-37;google_apis_playstore;x86_64")).toBe(true)
    expect(isAllowedAndroidSdkPackage("system-images;android-37;google_apis;arm64-v8a;extra")).toBe(false)
    expect(isAllowedAndroidSdkPackage("platform-tools && whoami")).toBe(false)
  })

  it("parses installed package paths and removes duplicates", () => {
    expect(
      parseInstalledAndroidSdkPackages(
        [
          "Installed packages:",
          "  Path | Version | Description | Location",
          "  platform-tools | 35.0.2 | Android SDK Platform-Tools | ...",
          "  platforms;android-37 | 1 | Android SDK Platform 37 | ...",
          "  platforms;android-37 | 1 | duplicate | ...",
          "  system-images;android-37;google_apis_playstore;x86_64 | 1 | image | ...",
        ].join("\n"),
      ),
    ).toEqual(["platform-tools", "platforms;android-37", "system-images;android-37;google_apis_playstore;x86_64"])
  })

  it("parses only available packages and ignores installed/update sections", () => {
    expect(
      parseAvailableAndroidSdkPackages(
        [
          "Installed Packages:",
          "  platform-tools | 35.0.2 | Installed",
          "Available Packages:",
          "  Path | Version | Description",
          "  platforms;android-38 | 1 | Platform",
          "  system-images;android-38;google_apis;arm64-v8a | 1 | Image",
          "  system-images;android-38;unknown;x86_64 | 1 | Unknown image",
          "Available Updates:",
          "  emulator | 36.0.0 | Update",
        ].join("\n"),
      ),
    ).toEqual(["platforms;android-38", "system-images;android-38;google_apis;arm64-v8a"])
  })
})
