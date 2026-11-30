// src/renderer/components/AudioOutputPopover.tsx

import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  Bluetooth,
  Headphones,
  Speaker,
  Tv,
  Usb,
  Volume2,
  Check,
  RefreshCw,
  ExternalLink,
  AlertTriangle,
  Sliders,
} from "lucide-react";
import { usePlayer } from "../context/PlayerContext.tsx";
import { describeOutputKind, type AudioOutputKind } from "../audio/audioOutput.ts";

export const AudioDeviceIcon: React.FC<{
  kind: AudioOutputKind;
  className?: string;
}> = ({ kind, className = "w-4 h-4" }) => {
  switch (kind) {
    case "bluetooth":
      return <Bluetooth className={className} />;
    case "headphones":
      return <Headphones className={className} />;
    case "hdmi":
      return <Tv className={className} />;
    case "usb":
      return <Usb className={className} />;
    case "speaker":
      return <Speaker className={className} />;
    default:
      return <Volume2 className={className} />;
  }
};

interface AudioOutputPopoverProps {
  isOpen: boolean;
  anchorRect: DOMRect | null;
  onClose: () => void;
}

export const AudioOutputPopover: React.FC<AudioOutputPopoverProps> = ({
  isOpen,
  anchorRect,
  onClose,
}) => {
  const {
    outputDevices,
    defaultOutputLabel,
    selectedOutputDeviceId,
    outputPermissionError,
    isRefreshingOutputs,
    setOutputDevice,
    refreshOutputDevices,
  } = usePlayer();

  const panelRef = useRef<HTMLDivElement | null>(null);
  const [pos, setPos] = useState<{ top: number; left: number }>({ top: 72, left: 24 });

  // Auto-unlock and refresh list once whenever opened
  useEffect(() => {
    if (!isOpen) return;
    void refreshOutputDevices(true);
  }, [isOpen, refreshOutputDevices]);

  // Smart viewport placement
  useLayoutEffect(() => {
    if (!isOpen || !anchorRect) return;
    const panelW = 320;
    const panelH = panelRef.current?.offsetHeight || 360;
    const margin = 12;

    let left = anchorRect.right - panelW;
    left = Math.max(margin, Math.min(window.innerWidth - panelW - margin, left));

    const spaceBelow = window.innerHeight - anchorRect.bottom - margin;
    const spaceAbove = anchorRect.top - margin;
    let top =
      spaceBelow >= Math.min(panelH, 260) || spaceBelow >= spaceAbove
        ? anchorRect.bottom + 8
        : anchorRect.top - panelH - 8;

    top = Math.max(margin, Math.min(window.innerHeight - panelH - margin, top));
    setPos({ top, left });
  }, [isOpen, anchorRect, outputDevices.length, outputPermissionError, isRefreshingOutputs]);

  // Close on Escape or outside click
  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    const onPointerDown = (e: MouseEvent) => {
      if (panelRef.current && !panelRef.current.contains(e.target as Node)) {
        onClose();
      }
    };
    window.addEventListener("keydown", onKey);
    const timer = setTimeout(() => {
      window.addEventListener("mousedown", onPointerDown);
    }, 0);
    return () => {
      window.removeEventListener("keydown", onKey);
      clearTimeout(timer);
      window.removeEventListener("mousedown", onPointerDown);
    };
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const handleSelect = async (deviceId: string, label: string) => {
    await setOutputDevice(deviceId, label);
    onClose();
  };

  const handleOpenMixer = () => {
    window.mochyApi?.openWindowsSoundMixer?.().catch(() => {});
  };

  const isDefaultActive = !selectedOutputDeviceId;

  return createPortal(
    <div
      ref={panelRef}
      style={{ top: pos.top, left: pos.left }}
      onClick={(e) => e.stopPropagation()}
      className="fixed z-[95] w-[320px] rounded-2xl border border-white/[0.14] bg-[#161821]/95 backdrop-blur-2xl shadow-[0_24px_60px_rgba(0,0,0,0.85)] overflow-hidden text-white select-none animate-fadeIn"
    >
      {/* Header */}
      <div className="flex items-center justify-between px-4 py-3 border-b border-white/[0.08]">
        <div className="flex items-center gap-2">
          <Sliders className="w-4 h-4 text-sky-400" />
          <span className="text-[13px] font-semibold text-white">Thiết bị phát âm thanh</span>
        </div>
        <button
          type="button"
          onClick={() => void refreshOutputDevices(true)}
          disabled={isRefreshingOutputs}
          title="Làm mới thiết bị"
          aria-label="Làm mới thiết bị"
          className="p-1.5 rounded-full text-white/60 hover:text-white hover:bg-white/[0.10] transition-colors cursor-pointer disabled:opacity-40"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${isRefreshingOutputs ? "animate-spin" : ""}`} />
        </button>
      </div>

      {/* Device List */}
      <div className="max-h-[300px] overflow-y-auto p-2 space-y-1">
        {/* System Default Option */}
        <button
          type="button"
          onClick={() => void handleSelect("", "")}
          className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-xl text-left transition-colors cursor-pointer ${
            isDefaultActive
              ? "bg-emerald-500/18 border border-emerald-400/35"
              : "bg-white/[0.03] hover:bg-white/[0.08] border border-transparent"
          }`}
        >
          <div
            className={`w-8 h-8 rounded-lg flex items-center justify-center flex-shrink-0 ${
              isDefaultActive ? "bg-emerald-500/25 text-emerald-300" : "bg-white/[0.08] text-white/70"
            }`}
          >
            <Volume2 className="w-4 h-4" />
          </div>
          <div className="min-w-0 flex-1">
            <div className="text-[12.5px] font-semibold text-white truncate">
              Mặc định hệ thống (System Default)
            </div>
            <div className="text-[11px] text-white/50 truncate">
              {defaultOutputLabel || "Theo cài đặt loa chính của Windows"}
            </div>
          </div>
          {isDefaultActive && <Check className="w-4 h-4 text-emerald-400 flex-shrink-0" />}
        </button>

        {/* Physical Devices */}
        {outputDevices.map((dev, index) => {
          const active = selectedOutputDeviceId === dev.deviceId;
          const roundedCls =
            outputDevices.length === 1
              ? "rounded-xl"
              : index === 0
                ? "rounded-t-xl rounded-b-md"
                : index === outputDevices.length - 1
                  ? "rounded-t-md rounded-b-xl"
                  : "rounded-md";
          return (
            <button
              key={dev.deviceId}
              type="button"
              onClick={() => void handleSelect(dev.deviceId, dev.label)}
              className={`w-full flex items-center gap-3 px-3 py-2.5 ${roundedCls} text-left transition-colors cursor-pointer ${
                active
                  ? "bg-emerald-500/18 border border-emerald-400/35"
                  : "bg-white/[0.04] hover:bg-white/[0.09] border border-transparent"
              }`}
            >
              <div
                className={`w-8 h-8 rounded-lg flex items-center justify-center flex-shrink-0 ${
                  active ? "bg-emerald-500/25 text-emerald-300" : "bg-white/[0.08] text-white/75"
                }`}
              >
                <AudioDeviceIcon kind={dev.kind} className="w-4 h-4" />
              </div>
              <div className="min-w-0 flex-1">
                <div className="text-[12.5px] font-medium text-white truncate">{dev.label}</div>
                <div className="text-[11px] text-white/50 truncate">
                  {describeOutputKind(dev.kind)}
                </div>
              </div>
              {active && <Check className="w-4 h-4 text-emerald-400 flex-shrink-0" />}
            </button>
          );
        })}

        {/* No-mic / permission fallback banner */}
        {(outputPermissionError || (outputDevices.length === 0 && !isRefreshingOutputs)) && (
          <div className="mt-1.5 rounded-xl border border-amber-400/30 bg-amber-500/10 p-3 space-y-2 text-[11.5px] text-amber-100">
            <div className="flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 text-amber-300 flex-shrink-0 mt-0.5" />
              <span>
                {outputPermissionError === "no_mic"
                  ? "Máy không có micro nên WebView2 chưa liệt kê được loa phụ."
                  : outputPermissionError === "denied"
                    ? "Chưa được cấp quyền liệt kê thiết bị âm thanh phụ."
                    : "Không phát hiện thêm thiết bị đầu ra phụ nào."}
                {" "}Bạn có thể định tuyến loa riêng cho Tày Music ngay trong Windows Sound Mixer.
              </span>
            </div>
            <button
              type="button"
              onClick={handleOpenMixer}
              className="w-full py-1.5 px-3 rounded-lg bg-amber-400 text-black hover:bg-amber-300 font-semibold text-[11.5px] flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
            >
              <ExternalLink className="w-3.5 h-3.5" />
              <span>Mở Windows Sound Mixer</span>
            </button>
          </div>
        )}
      </div>

      {/* Footer */}
      <div className="flex items-center justify-between gap-2 px-3 py-2.5 border-t border-white/[0.08] bg-white/[0.02]">
        <button
          type="button"
          onClick={() => void refreshOutputDevices(true)}
          disabled={isRefreshingOutputs}
          className="text-[11px] font-medium text-white/65 hover:text-white flex items-center gap-1.5 transition-colors cursor-pointer disabled:opacity-40"
        >
          <RefreshCw className={`w-3 h-3 ${isRefreshingOutputs ? "animate-spin" : ""}`} />
          <span>Làm mới thiết bị</span>
        </button>

        <button
          type="button"
          onClick={handleOpenMixer}
          className="text-[11px] font-medium text-sky-300 hover:text-sky-200 flex items-center gap-1 transition-colors cursor-pointer"
        >
          <span>Cài đặt âm thanh Windows</span>
          <ExternalLink className="w-3 h-3" />
        </button>
      </div>
    </div>,
    document.body,
  );
};
