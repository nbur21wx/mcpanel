import { useCallback, useEffect, useRef, useState } from "react";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";

interface ConsoleProps {
  lines: string[];
  /** Lines the parent dropped from the front of its capped buffer. */
  dropped?: number;
  disabled: boolean;
  onSubmit: (command: string) => void;
  /** Sent commands, newest last. Owned by the parent so it outlives this tab. */
  history: string[];
}

export function Console({ lines, dropped = 0, disabled, onSubmit, history }: ConsoleProps) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const termRef = useRef<Terminal | null>(null);
  /** Absolute number of lines (including dropped ones) already handled. */
  const writtenRef = useRef(0);
  const inputRef = useRef<HTMLInputElement | null>(null);
  /** Index into history while browsing; -1 means "not browsing". */
  const browseRef = useRef(-1);
  const [clearedAt, setClearedAt] = useState(0);

  // Create the terminal once.
  useEffect(() => {
    if (!hostRef.current) return;
    const term = new Terminal({
      convertEol: true,
      fontSize: 13,
      fontFamily: getComputedStyle(document.documentElement).getPropertyValue("--mono"),
      theme: {
        background: "#111314",
        foreground: "#e9eeed",
        cursor: "#52d3c6",
        selectionBackground: "#2f3a3b",
        black: "#16191a",
        brightBlack: "#8a9493",
      },
      cursorBlink: false,
      disableStdin: true,
      screenReaderMode: true,
      scrollback: 5000,
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(hostRef.current);
    fit.fit();

    // xterm measures the character cell once; measure again when the web font lands.
    let alive = true;
    void document.fonts.load('13px "IBM Plex Mono"').then(() => {
      if (!alive) return;
      const family = term.options.fontFamily;
      term.options.fontFamily = "monospace";
      term.options.fontFamily = family;
      fit.fit();
    });

    termRef.current = term;
    // A new terminal is empty, so everything has to be written again.
    writtenRef.current = 0;

    // Refit when the box changes for any reason, not only window resizes.
    const observer = new ResizeObserver(() => fit.fit());
    observer.observe(hostRef.current);

    return () => {
      alive = false;
      observer.disconnect();
      term.dispose();
      termRef.current = null;
    };
  }, []);

  // Write only newly arrived lines, so history isn't rewritten each render.
  useEffect(() => {
    const term = termRef.current;
    if (!term) return;

    // Positions are absolute, so the parent trimming its capped buffer does
    // not shift what has been written or cleared.
    const total = dropped + lines.length;
    const fresh = lines.slice(Math.max(0, Math.max(writtenRef.current, clearedAt) - dropped));
    for (const line of fresh) {
      writeColored(term, stripAnsi(line));
    }
    writtenRef.current = total;
  }, [lines, dropped, clearedAt]);

  const submit = useCallback(
    (value: string) => {
      const command = value.trim();
      if (!command) return;
      onSubmit(command);
      history.push(command);
      browseRef.current = -1;
    },
    [onSubmit, history],
  );

  return (
    <div className="console-wrap">
      <div className="console-box">
        <div className="console" ref={hostRef} />
        {dropped + lines.length <= Math.max(clearedAt, dropped) && (
          <p className="console-empty">
            {disabled
              ? "Server is not running. Output appears here once it starts."
              : "No output yet."}
          </p>
        )}
      </div>
      <form
        className="console-input"
        onSubmit={(event) => {
          event.preventDefault();
          const input = event.currentTarget.elements.namedItem("command") as HTMLInputElement | null;
          if (!input) return;
          submit(input.value);
          input.value = "";
        }}
      >
        <span className="prompt">&gt;</span>
        <input
          ref={inputRef}
          name="command"
          aria-label="console command"
          autoComplete="off"
          spellCheck={false}
          placeholder={disabled ? "server is not running" : "type a command"}
          disabled={disabled}
          onKeyDown={(event) => {
            if (event.key === "ArrowUp") {
              event.preventDefault();
              if (history.length === 0) return;
              browseRef.current =
                browseRef.current === -1
                  ? history.length - 1
                  : Math.max(browseRef.current - 1, 0);
              event.currentTarget.value = history[browseRef.current] ?? "";
            } else if (event.key === "ArrowDown") {
              event.preventDefault();
              if (browseRef.current === -1) return;
              browseRef.current += 1;
              if (browseRef.current >= history.length) {
                browseRef.current = -1;
                event.currentTarget.value = "";
              } else {
                event.currentTarget.value = history[browseRef.current] ?? "";
              }
            }
          }}
        />
        <button
          type="button"
          className="btn btn-ghost btn-sm"
          title="clear the console view"
          onClick={() => {
            termRef.current?.reset();
            setClearedAt(dropped + lines.length);
            inputRef.current?.focus();
          }}
        >
          Clear
        </button>
      </form>
    </div>
  );
}

/** Colour lines by Minecraft log level; everything else stays default. */
function writeColored(term: Terminal, line: string): void {
  if (/\b(ERROR|SEVERE)\b/.test(line)) {
    term.writeln(`\x1b[38;2;255;125;114m${line}\x1b[0m`);
  } else if (/\bWARN(ING)?\b/.test(line)) {
    term.writeln(`\x1b[38;2;239;194;87m${line}\x1b[0m`);
  } else if (line.includes("Done (") || line.includes("joined the game")) {
    term.writeln(`\x1b[38;2;121;212;136m${line}\x1b[0m`);
  } else if (line.includes("left the game")) {
    term.writeln(`\x1b[38;2;138;148;147m${line}\x1b[0m`);
  } else {
    term.writeln(line);
  }
}

/** xterm renders ANSI, but Minecraft's § color codes are not ANSI. */
function stripAnsi(text: string): string {
  return text.replace(/\x1b\[[0-9;]*[A-Za-z]/g, "");
}
