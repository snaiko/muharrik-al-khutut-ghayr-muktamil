/**
 * SVG path parser utility (absolute commands only).
 * Kept here for backward compatibility — the AI tracing implementation has
 * been replaced by the local Potrace WASM engine in `potraceTracer.ts`.
 */
export function parseSVGPath(d: string): { type: string; x?: number; y?: number; cp1x?: number; cp1y?: number; cp2x?: number; cp2y?: number }[] {
  const commands: any[] = [];
  const regex = /([MLCQZ])\s*([-\d.,\s]*)/gi;
  let match;

  while ((match = regex.exec(d)) !== null) {
    const cmd = match[1].toUpperCase();
    const args = match[2]
      .trim()
      .split(/[\s,]+/)
      .filter(s => s.length > 0)
      .map(Number);

    switch (cmd) {
      case 'M':
        for (let i = 0; i < args.length; i += 2) {
          commands.push({ type: i === 0 ? 'M' : 'L', x: args[i], y: args[i + 1] });
        }
        break;
      case 'L':
        for (let i = 0; i < args.length; i += 2) {
          commands.push({ type: 'L', x: args[i], y: args[i + 1] });
        }
        break;
      case 'C':
        for (let i = 0; i < args.length; i += 6) {
          commands.push({
            type: 'C',
            cp1x: args[i], cp1y: args[i + 1],
            cp2x: args[i + 2], cp2y: args[i + 3],
            x: args[i + 4], y: args[i + 5]
          });
        }
        break;
      case 'Q':
        for (let i = 0; i < args.length; i += 4) {
          commands.push({
            type: 'Q',
            cp1x: args[i], cp1y: args[i + 1],
            x: args[i + 2], y: args[i + 3]
          });
        }
        break;
      case 'Z':
        commands.push({ type: 'Z' });
        break;
    }
  }

  return commands;
}
