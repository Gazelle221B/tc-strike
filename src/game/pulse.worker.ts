let timer: ReturnType<typeof setInterval> | undefined
self.onmessage = ({ data: running }: MessageEvent<boolean>) => {
  if (timer !== undefined) clearInterval(timer)
  timer = running ? setInterval(() => self.postMessage(null), 8) : undefined
}
export {}
