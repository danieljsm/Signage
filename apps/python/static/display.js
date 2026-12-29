const slide = document.querySelector("#slide");
const standby = document.querySelector("#standby");
const clock = document.querySelector("#clock");
let activeFilename = "";

async function refreshDisplay() {
  try {
    const response = await fetch("/api/now", { cache: "no-store" });
    const state = await response.json();
    const filename = state.media?.filename || "";
    if (filename === activeFilename) return;
    activeFilename = filename;
    if (!filename) {
      slide.classList.remove("visible");
      window.setTimeout(() => {
        slide.hidden = true;
        standby.hidden = false;
        requestAnimationFrame(() => standby.classList.add("visible"));
      }, 450);
      return;
    }
    const nextSource = `/media/${encodeURIComponent(filename)}`;
    const preloadedImage = new Image();
    preloadedImage.onload = () => {
      slide.src = nextSource;
      slide.classList.add("visible");
      standby.classList.remove("visible");
      window.setTimeout(() => { standby.hidden = true; }, 500);
    };
    preloadedImage.src = nextSource;
    slide.hidden = false;
  } catch {
    // Keep the last known display state during a brief server reconnect.
  }
}

function updateClock() {
  clock.textContent = new Intl.DateTimeFormat([], { hour: "2-digit", minute: "2-digit" }).format(new Date());
}

updateClock();
refreshDisplay();
setInterval(refreshDisplay, 15000);
setInterval(updateClock, 30000);