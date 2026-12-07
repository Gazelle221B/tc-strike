import { getCurrentWindow } from '@tauri-apps/api/window'

export async function toggleFullscreen() {
  if ('__TAURI_INTERNALS__' in window) {
    try {
      const appWindow = getCurrentWindow()
      const fullscreen = await appWindow.isFullscreen()
      await appWindow.setFullscreen(!fullscreen)
      return
    } catch (error) {
      console.warn('Tauri fullscreen failed. Trying the browser Fullscreen API.', error)
    }
  }

  if (document.fullscreenElement) {
    await document.exitFullscreen()
  } else {
    await document.documentElement.requestFullscreen()
  }
}
