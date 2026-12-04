/**
 * A stand-in for the phone's camera and recorder, run in a page: a headless browser has no camera.
 * Stopping hands over a few bytes under a video's type; nothing in a journey plays or reads them.
 * A string, because the root test project has no DOM types.
 */
export const STAND_IN_CAMERA = `(() => {
  class Recorder {
    static isTypeSupported(type) { return type.startsWith('video/mp4'); }
    state = 'inactive';
    mimeType = 'video/mp4';
    start() { this.state = 'recording'; }
    stop() {
      this.state = 'inactive';
      this.ondataavailable({ data: new Blob(['synthetic video of an extra shelf']) });
      this.onstop();
    }
  }
  Object.defineProperty(window, 'MediaRecorder', { configurable: true, value: Recorder });
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: { getUserMedia: async () => new MediaStream() },
  });
})()`;
