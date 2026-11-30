// src/renderer/audio/audioOutput.ts

export type AudioOutputKind =
  | "default"
  | "bluetooth"
  | "headphones"
  | "hdmi"
  | "usb"
  | "speaker";

export interface AudioOutputDevice {
  deviceId: string;
  groupId: string;
  label: string;
  kind: AudioOutputKind;
  isDefault: boolean;
}

export type AudioOutputPermissionError = "no_mic" | "denied" | "unsupported" | null;

export interface EnumerateOutputsResult {
  devices: AudioOutputDevice[];
  defaultSystemLabel: string | null;
  needsPermission: boolean;
  permissionError: AudioOutputPermissionError;
}

export const OUTPUT_DEVICE_ID_KEY = "tay_music_output_device_id";
export const OUTPUT_DEVICE_LABEL_KEY = "tay_music_output_device_label";

export function classifyAudioOutputKind(
  label: string,
  isDefault = false,
): AudioOutputKind {
  if (isDefault) return "default";
  const lower = (label || "").toLowerCase();

  if (
    /bluetooth|airpods|galaxy buds|buds|wh-1000|wf-1000|bose|jbl|marshall|freebuds|hands-free|wireless|tws|bt-/.test(
      lower,
    )
  ) {
    return "bluetooth";
  }

  if (
    /headphone|headset|earbud|earphone|tai nghe|hyperx|razer|steelseries|corsair|sennheiser|beyerdynamic|audio-technica|logitech g|arctis|cloud /.test(
      lower,
    )
  ) {
    return "headphones";
  }

  if (
    /hdmi|display|monitor|nvidia|amd high definition|intel\(r\) display|\btv\b|screen|\blg \b|\bdell \b|samsung|asus|aoc|\bmsi\b|benq|viewsonic/.test(
      lower,
    )
  ) {
    return "hdmi";
  }

  if (
    /\busb\b|\bdac\b|focusrite|scarlett|fiio|topping|\bifi \b|sound blaster|audio interface|dongle|type-c/.test(
      lower,
    )
  ) {
    return "usb";
  }

  return "speaker";
}

export function describeOutputKind(kind: AudioOutputKind): string {
  switch (kind) {
    case "default":
      return "Mặc định hệ thống";
    case "bluetooth":
      return "Thiết bị Bluetooth";
    case "headphones":
      return "Tai nghe";
    case "hdmi":
      return "HDMI / Màn hình";
    case "usb":
      return "USB Audio / DAC";
    default:
      return "Loa ngoài / Hệ thống";
  }
}

export function readSavedOutputDevice(): { deviceId: string; label: string } {
  try {
    const deviceId = localStorage.getItem(OUTPUT_DEVICE_ID_KEY) || "";
    const label = localStorage.getItem(OUTPUT_DEVICE_LABEL_KEY) || "";
    return { deviceId: deviceId.trim(), label: label.trim() };
  } catch {
    return { deviceId: "", label: "" };
  }
}

export function saveOutputDevice(deviceId: string, label: string): void {
  try {
    const cleanId = (deviceId || "").trim();
    const cleanLabel = (label || "").trim();
    if (!cleanId) {
      localStorage.removeItem(OUTPUT_DEVICE_ID_KEY);
      localStorage.removeItem(OUTPUT_DEVICE_LABEL_KEY);
    } else {
      localStorage.setItem(OUTPUT_DEVICE_ID_KEY, cleanId);
      localStorage.setItem(OUTPUT_DEVICE_LABEL_KEY, cleanLabel);
    }
  } catch {}
}

export function matchSavedOutputDevice(
  devices: AudioOutputDevice[],
  savedId: string,
  savedLabel: string,
): AudioOutputDevice | null {
  const cleanId = (savedId || "").trim();
  const cleanLabel = (savedLabel || "").trim().toLowerCase();
  if (!cleanId && !cleanLabel) return null;

  if (cleanId) {
    const byId = devices.find((d) => d.deviceId === cleanId);
    if (byId) return byId;
  }

  if (cleanLabel) {
    const byLabel = devices.find((d) => d.label.trim().toLowerCase() === cleanLabel);
    if (byLabel) return byLabel;
  }

  return null;
}

function stripDefaultPrefix(label: string): string {
  return label
    .replace(/^(Default|Mặc định)\s*[-–—]\s*/i, "")
    .replace(/^Communications\s*[-–—]\s*/i, "")
    .trim();
}

export async function enumerateAudioOutputs(
  unlockWithMic = false,
): Promise<EnumerateOutputsResult> {
  if (
    typeof navigator === "undefined" ||
    !navigator.mediaDevices ||
    typeof navigator.mediaDevices.enumerateDevices !== "function"
  ) {
    return {
      devices: [],
      defaultSystemLabel: null,
      needsPermission: false,
      permissionError: "unsupported",
    };
  }

  const readOutputs = async (): Promise<{
    devices: AudioOutputDevice[];
    defaultSystemLabel: string | null;
    needsPermission: boolean;
  }> => {
    const all = await navigator.mediaDevices.enumerateDevices();
    const outputs = all.filter((d) => d.kind === "audiooutput");

    let defaultSystemLabel: string | null = null;
    const seen = new Set<string>();
    const devices: AudioOutputDevice[] = [];

    for (const item of outputs) {
      const id = (item.deviceId || "").trim();
      const rawLabel = (item.label || "").trim();

      if (id === "default") {
        if (rawLabel) {
          defaultSystemLabel = stripDefaultPrefix(rawLabel) || rawLabel;
        }
        continue;
      }
      if (!id || id === "communications" || seen.has(id)) {
        continue;
      }
      seen.add(id);

      const displayLabel = rawLabel || `Thiết bị phát (${id.slice(0, 6)})`;
      devices.push({
        deviceId: id,
        groupId: item.groupId || "",
        label: displayLabel,
        kind: classifyAudioOutputKind(displayLabel, false),
        isDefault: false,
      });
    }

    const hasBlankLabels = outputs.some((d) => !d.label?.trim());
    const needsPermission = devices.length === 0 || hasBlankLabels;

    return { devices, defaultSystemLabel, needsPermission };
  };

  let initial = await readOutputs();
  let permissionError: AudioOutputPermissionError = null;

  if (
    unlockWithMic &&
    initial.needsPermission &&
    typeof navigator.mediaDevices.getUserMedia === "function"
  ) {
    let stream: MediaStream | null = null;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch (err: any) {
      const name = String(err?.name || "");
      if (
        name === "NotFoundError" ||
        name === "DevicesNotFoundError" ||
        name === "OverconstrainedError"
      ) {
        permissionError = "no_mic";
      } else {
        permissionError = "denied";
      }
    } finally {
      if (stream) {
        stream.getTracks().forEach((track) => {
          try {
            track.stop();
          } catch {}
        });
      }
    }

    initial = await readOutputs();
  }

  return {
    devices: initial.devices,
    defaultSystemLabel: initial.defaultSystemLabel,
    needsPermission: initial.needsPermission,
    permissionError,
  };
}
