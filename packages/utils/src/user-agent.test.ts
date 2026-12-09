import { describe, expect, it } from 'vitest';
import { isMobileDeviceLabel, parseUserAgent } from './user-agent';

const ANDROID_WEBVIEW =
  'Mozilla/5.0 (Linux; Android 15; Pixel 8 Build/AP3A; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/131.0.0.0 Mobile Safari/537.36';
const IPHONE_WEBVIEW =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148';
const MAC_WEBVIEW =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)';
const MAC_CHROME =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

describe('isMobileDeviceLabel', () => {
  it('is true for the labels of phones and tablets', () => {
    expect(isMobileDeviceLabel(parseUserAgent(ANDROID_WEBVIEW))).toBe(true); // Chrome · Android
    expect(isMobileDeviceLabel(parseUserAgent(IPHONE_WEBVIEW))).toBe(true); // iOS
    expect(isMobileDeviceLabel('Safari · iOS')).toBe(true);
    expect(isMobileDeviceLabel('Android')).toBe(true);
  });

  it('is false for computers and for a missing or unknown label', () => {
    expect(isMobileDeviceLabel(parseUserAgent(MAC_WEBVIEW))).toBe(false); // macOS
    expect(isMobileDeviceLabel(parseUserAgent(MAC_CHROME))).toBe(false); // Chrome · macOS
    expect(isMobileDeviceLabel('Firefox · Windows')).toBe(false);
    expect(isMobileDeviceLabel('Unknown')).toBe(false);
    expect(isMobileDeviceLabel(undefined)).toBe(false);
    expect(isMobileDeviceLabel(null)).toBe(false);
  });

  it('matches the system at the end of the label only', () => {
    expect(isMobileDeviceLabel('macOS')).toBe(false); // contains "OS", not "iOS" as a word
    expect(isMobileDeviceLabel('Android TV box')).toBe(false);
  });
});
