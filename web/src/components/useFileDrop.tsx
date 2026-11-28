import { useCallback, useEffect, useRef, useState, type DragEvent } from "react";

/**
 * Drag and drop for every file upload in the console. Spread `zoneProps` on
 * the upload area and render <DropHint> inside it: while files from Finder,
 * Photos or a browser hover the area it gets a dashed brand outline and a
 * short label (ds.css, "Drop a file"). A drop hands ONE file to `onFile`,
 * the same function the file picker calls, so validation, size limits and
 * errors stay in one place. The picker (click and keyboard) is untouched.
 *
 * Enter and leave are counted, so moving over the zone's own children does
 * not flicker. installDropGuard() keeps a drop outside a zone from making
 * the browser open the file in place of the app.
 */

type Options = {
  /** Same format as <input accept>: "image/*,image/png,.pdf". The first matching file wins; with none matching the first file goes on, so the caller's own check shows its usual error. */
  accept?: string;
  onFile: (file: File) => void;
  /** No drop highlight and no upload (library full, upload running). */
  disabled?: boolean;
};

export type DropZoneProps = {
  onDragEnter: (e: DragEvent<HTMLElement>) => void;
  onDragOver: (e: DragEvent<HTMLElement>) => void;
  onDragLeave: (e: DragEvent<HTMLElement>) => void;
  onDrop: (e: DragEvent<HTMLElement>) => void;
  "data-drop-zone": "";
  "data-dropping"?: "";
};

/** True when the drag carries files (not text or a link dragged inside the page). */
export function hasFiles(dt: DataTransfer | null | undefined): boolean {
  if (!dt) return false;
  return Array.from(dt.types ?? []).includes("Files");
}

/** Does this file fit an <input accept> list? An empty list takes anything. */
export function matchesAccept(file: File, accept?: string): boolean {
  const rules = (accept ?? "").split(",").map((r) => r.trim().toLowerCase()).filter(Boolean);
  if (rules.length === 0) return true;
  const type = (file.type || "").toLowerCase();
  const name = file.name.toLowerCase();
  return rules.some((r) => {
    if (r.startsWith(".")) return name.endsWith(r);
    if (r.endsWith("/*")) return type.startsWith(r.slice(0, -1));
    return type === r;
  });
}

/** The file a drop uploads: the first that fits `accept`, else the first one. */
export function pickDropped(files: FileList | File[] | null | undefined, accept?: string): File | undefined {
  const list = Array.from(files ?? []);
  return list.find((f) => matchesAccept(f, accept)) ?? list[0];
}

export function useFileDrop({ accept, onFile, disabled = false }: Options): { over: boolean; zoneProps: DropZoneProps } {
  const [over, setOver] = useState(false);
  const depth = useRef(0);
  const latest = useRef({ accept, onFile, disabled });
  latest.current = { accept, onFile, disabled };

  const reset = useCallback(() => {
    depth.current = 0;
    setOver(false);
  }, []);

  useEffect(() => {
    installDropGuard();
  }, []);

  useEffect(() => {
    if (disabled) reset();
  }, [disabled, reset]);

  // A drag that ends somewhere else (dropped outside the zone, or a child
  // removed mid drag) may never send a balancing dragleave: clear it here.
  useEffect(() => {
    if (!over) return;
    const end = () => reset();
    window.addEventListener("drop", end);
    window.addEventListener("dragend", end);
    return () => {
      window.removeEventListener("drop", end);
      window.removeEventListener("dragend", end);
    };
  }, [over, reset]);

  const onDragEnter = useCallback((e: DragEvent<HTMLElement>) => {
    if (!hasFiles(e.dataTransfer)) return;
    e.preventDefault();
    if (latest.current.disabled) return;
    depth.current += 1;
    setOver(true);
  }, []);

  const onDragOver = useCallback((e: DragEvent<HTMLElement>) => {
    if (!hasFiles(e.dataTransfer)) return;
    e.preventDefault();
    if (latest.current.disabled) {
      e.dataTransfer.dropEffect = "none";
      return;
    }
    e.dataTransfer.dropEffect = "copy";
  }, []);

  const onDragLeave = useCallback((e: DragEvent<HTMLElement>) => {
    if (!hasFiles(e.dataTransfer) || latest.current.disabled) return;
    depth.current = Math.max(0, depth.current - 1);
    if (depth.current === 0) setOver(false);
  }, []);

  const onDrop = useCallback((e: DragEvent<HTMLElement>) => {
    if (!hasFiles(e.dataTransfer)) return;
    // Also over a native file input: the browser would set its files and the
    // upload would run twice. One path: ours.
    e.preventDefault();
    reset();
    const { accept: a, onFile: pick, disabled: off } = latest.current;
    if (off) return;
    const file = pickDropped(e.dataTransfer.files, a);
    if (file) pick(file);
  }, [reset]);

  return {
    over,
    zoneProps: {
      onDragEnter, onDragOver, onDragLeave, onDrop,
      "data-drop-zone": "",
      ...(over ? { "data-dropping": "" as const } : {}),
    },
  };
}

/** The label over a zone while files hover it. Screen readers use the picker, so it is hidden from them. */
export function DropHint({ over, label }: { over: boolean; label: string }) {
  if (!over) return null;
  return (
    <span className="drop-hint" aria-hidden="true">
      <span className="drop-hint__label">{label}</span>
    </span>
  );
}

let guarded = false;

/** Files dropped outside an upload area do nothing, instead of the browser leaving the app to show the file. Idempotent. */
export function installDropGuard(target: Window = window): void {
  if (guarded) return;
  guarded = true;
  target.addEventListener("dragover", (e) => {
    if (!hasFiles(e.dataTransfer) || e.defaultPrevented) return;
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = "none";
  });
  target.addEventListener("drop", (e) => {
    if (hasFiles(e.dataTransfer)) e.preventDefault();
  });
}
