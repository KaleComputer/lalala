// lucide icons (ISC, lucide.dev), each straight from its own lucide-react module: the icon set's own
// shapes, without loading the package's index (the app's dev server would load all of lucide).
import { createElement } from "react";

import { __iconNode as Phone } from "lucide-react/dist/esm/icons/phone.js";
import { __iconNode as PhoneOff } from "lucide-react/dist/esm/icons/phone-off.js";
import { __iconNode as Plus } from "lucide-react/dist/esm/icons/plus.js";
import { __iconNode as ArrowUp } from "lucide-react/dist/esm/icons/arrow-up.js";
import { __iconNode as Reply } from "lucide-react/dist/esm/icons/reply.js";
import { __iconNode as Copy } from "lucide-react/dist/esm/icons/copy.js";
import { __iconNode as ArrowDown } from "lucide-react/dist/esm/icons/arrow-down.js";
import { __iconNode as ArrowUpRight } from "lucide-react/dist/esm/icons/arrow-up-right.js";
import { __iconNode as MessageSquare } from "lucide-react/dist/esm/icons/message-square.js";
import { __iconNode as LayoutDashboard } from "lucide-react/dist/esm/icons/layout-dashboard.js";
import { __iconNode as Network } from "lucide-react/dist/esm/icons/network.js";
import { __iconNode as Ellipsis } from "lucide-react/dist/esm/icons/ellipsis.js";
import { __iconNode as ChevronRight } from "lucide-react/dist/esm/icons/chevron-right.js";
import { __iconNode as ChevronDown } from "lucide-react/dist/esm/icons/chevron-down.js";
import { __iconNode as Cpu } from "lucide-react/dist/esm/icons/cpu.js";
import { __iconNode as FoldVertical } from "lucide-react/dist/esm/icons/fold-vertical.js";
import { __iconNode as RotateCcw } from "lucide-react/dist/esm/icons/rotate-ccw.js";
import { __iconNode as Plug } from "lucide-react/dist/esm/icons/plug.js";
import { __iconNode as Settings } from "lucide-react/dist/esm/icons/settings.js";
import { __iconNode as X } from "lucide-react/dist/esm/icons/x.js";
import { __iconNode as KeyRound } from "lucide-react/dist/esm/icons/key-round.js";
import { __iconNode as FileText } from "lucide-react/dist/esm/icons/file-text.js";
import { __iconNode as Bluetooth } from "lucide-react/dist/esm/icons/bluetooth.js";
import { __iconNode as Mic } from "lucide-react/dist/esm/icons/mic.js";
import { __iconNode as MicOff } from "lucide-react/dist/esm/icons/mic-off.js";
import { __iconNode as Volume2 } from "lucide-react/dist/esm/icons/volume-2.js";
import { __iconNode as Minimize2 } from "lucide-react/dist/esm/icons/minimize-2.js";
import { __iconNode as Check } from "lucide-react/dist/esm/icons/check.js";
import { __iconNode as TriangleAlert } from "lucide-react/dist/esm/icons/triangle-alert.js";
import { __iconNode as Factory } from "lucide-react/dist/esm/icons/factory.js";
import { __iconNode as Layers } from "lucide-react/dist/esm/icons/layers.js";
import { __iconNode as Crosshair } from "lucide-react/dist/esm/icons/crosshair.js";
import { __iconNode as Pencil } from "lucide-react/dist/esm/icons/pencil.js";
import { __iconNode as Trash2 } from "lucide-react/dist/esm/icons/trash-2.js";
import { __iconNode as Play } from "lucide-react/dist/esm/icons/play.js";
import { __iconNode as Pause } from "lucide-react/dist/esm/icons/pause.js";
import { __iconNode as ArrowLeft } from "lucide-react/dist/esm/icons/arrow-left.js";
import { __iconNode as Archive } from "lucide-react/dist/esm/icons/archive.js";
import { __iconNode as LayoutGrid } from "lucide-react/dist/esm/icons/layout-grid.js";
import { __iconNode as Sparkles } from "lucide-react/dist/esm/icons/sparkles.js";
import { __iconNode as Hand } from "lucide-react/dist/esm/icons/hand.js";
import { __iconNode as Send } from "lucide-react/dist/esm/icons/send.js";
import { __iconNode as LoaderCircle } from "lucide-react/dist/esm/icons/loader-circle.js";
import { __iconNode as RotateCw } from "lucide-react/dist/esm/icons/rotate-cw.js";

type Part = readonly [string, Readonly<Record<string, string>>];

const ICONS = {
  "phone": Phone,
  "phone-off": PhoneOff,
  "plus": Plus,
  "arrow-up": ArrowUp,
  "reply": Reply,
  "copy": Copy,
  "arrow-down": ArrowDown,
  "arrow-up-right": ArrowUpRight,
  "message-square": MessageSquare,
  "layout-dashboard": LayoutDashboard,
  "network": Network,
  "ellipsis": Ellipsis,
  "chevron-right": ChevronRight,
  "chevron-down": ChevronDown,
  "cpu": Cpu,
  "fold-vertical": FoldVertical,
  "rotate-ccw": RotateCcw,
  "plug": Plug,
  "settings": Settings,
  "x": X,
  "key-round": KeyRound,
  "file-text": FileText,
  "bluetooth": Bluetooth,
  "mic": Mic,
  "mic-off": MicOff,
  "volume-2": Volume2,
  "minimize-2": Minimize2,
  "check": Check,
  "triangle-alert": TriangleAlert,
  "factory": Factory,
  "layers": Layers,
  "crosshair": Crosshair,
  "pencil": Pencil,
  "trash-2": Trash2,
  "play": Play,
  "pause": Pause,
  "arrow-left": ArrowLeft,
  "archive": Archive,
  "layout-grid": LayoutGrid,
  "sparkles": Sparkles,
  "hand": Hand,
  "send": Send,
  "loader-circle": LoaderCircle,
  "rotate-cw": RotateCw,
} satisfies Record<string, ReadonlyArray<Part>>;

export type IconName = keyof typeof ICONS;

/** A lucide icon: 1.75 stroke, square caps (look.md), sized by the font. */
export function Icon({ name, size }: { readonly name: IconName; readonly size?: number }) {
  return (
    <svg
      className="v3-icon"
      viewBox="0 0 24 24"
      width={size ?? "1em"}
      height={size ?? "1em"}
      aria-hidden="true"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.75}
      strokeLinecap="square"
      strokeLinejoin="miter"
    >
      {(ICONS[name] as ReadonlyArray<Part>).map(([tag, { rx: _rx, ry: _ry, key: _key, ...attrs }], index) =>
        // Square corners, like every plate in lalala: lucide's rounded rects lose their radius.
        createElement(tag, { key: index, ...attrs }),
      )}
    </svg>
  );
}
