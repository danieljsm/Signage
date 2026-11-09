const mediaGrid = document.querySelector("#media-grid");
const scheduleList = document.querySelector("#schedule-list");
const mediaSelect = document.querySelector("#schedule-media");
const uploadInput = document.querySelector("#image-input");
const toast = document.querySelector("#toast");
const startPlayerButton = document.querySelector("#start-player");
const userSection = document.querySelector("#users-section");
const userList = document.querySelector("#user-list");
const userForm = document.querySelector("#user-form");
let toastTimer;
let csrfToken = "";

function showToast(message) {
  toast.textContent = message;
  toast.classList.add("visible");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove("visible"), 3800);
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (character) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[character]);
}

function formatDate(value) {
  return new Date(value).toLocaleString([], {
    weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit",
  });
}

async function api(url, options = {}) {
  const headers = new Headers(options.headers || {});
  if (options.method && options.method.toUpperCase() !== "GET") {
    headers.set("X-CSRF-Token", csrfToken);
  }
  const response = await fetch(url, { ...options, headers });
  if (!response.ok) {
    let message = `Request failed (${response.status}).`;
    try { message = (await response.json()).error || message; } catch { /* use fallback */ }
    const error = new Error(message);
    error.status = response.status;
    throw error;
  }
  return response.status === 204 ? null : response.json();
}

function renderMedia(media, schedules) {
  document.querySelector("#nav-count").textContent = media.length;
  document.querySelector("#metric-media").innerHTML = `${media.length} <span class="metric-unit">images</span>`;
  mediaSelect.innerHTML = '<option value="">Choose from library</option>' + media
    .map((item) => `<option value="${escapeHtml(item.id)}">${escapeHtml(item.name)}</option>`).join("");
  document.querySelector("#library-empty").hidden = media.length > 0;
  mediaGrid.innerHTML = media.map((item, index) => {
    const assigned = schedules.some((schedule) => schedule.media_id === item.id);
    return `<article class="media-card" style="--card-order:${index}">
      <div class="media-preview"><img src="/media/${encodeURIComponent(item.filename)}" alt="" loading="lazy">
        <span class="resolution-tag">1920 × 1080</span></div>
      <div class="media-card-info"><div class="media-name" title="${escapeHtml(item.name)}">${escapeHtml(item.name)}</div>
        <button class="icon-action" type="button" data-delete-media="${escapeHtml(item.id)}" aria-label="Delete ${escapeHtml(item.name)}" title="Delete image" ${assigned ? "disabled" : ""}>×</button></div>
      <div class="media-card-meta">ADDED ${escapeHtml(new Date(item.uploaded_at).toLocaleDateString())}</div>
    </article>`;
  }).join("");
}

function renderSchedules(schedules, media) {
  const mediaById = new Map(media.map((item) => [item.id, item]));
  const sorted = [...schedules].sort((a, b) => a.start_at.localeCompare(b.start_at));
  const now = new Date();
  const upcoming = sorted.filter((schedule) => new Date(schedule.end_at) > now).length;
  document.querySelector("#metric-upcoming").innerHTML = `${upcoming} <span class="metric-unit">slots</span>`;
  document.querySelector("#schedule-empty").hidden = sorted.length > 0;
  scheduleList.innerHTML = sorted.map((schedule) => {
    const item = mediaById.get(schedule.media_id);
    if (!item) return "";
    const isLive = new Date(schedule.start_at) <= now && now < new Date(schedule.end_at);
    return `<article class="schedule-row ${isLive ? "is-live" : ""}">
      <div class="schedule-image"><img src="/media/${encodeURIComponent(item.filename)}" alt=""></div>
      <div class="schedule-item-name"><span>${escapeHtml(item.name)}</span>${isLive ? '<span class="schedule-live"><i></i> ON AIR</span>' : ""}</div>
      <div class="schedule-times"><span>${formatDate(schedule.start_at)}</span><b>→</b><span>${formatDate(schedule.end_at)}</span></div>
      <button class="icon-action schedule-delete" type="button" data-delete-schedule="${escapeHtml(schedule.id)}" aria-label="Remove schedule" title="Remove schedule">×</button>
    </article>`;
  }).join("");
}

function renderNow(media, schedules) {
  const now = new Date();
  const active = schedules
    .filter((schedule) => new Date(schedule.start_at) <= now && now < new Date(schedule.end_at))
    .sort((a, b) => b.start_at.localeCompare(a.start_at))[0];
  const current = media.find((item) => item.id === active?.media_id);
  document.querySelector("#now-playing").textContent = current?.name || "Nothing scheduled";
  document.querySelector("#now-detail").textContent = active
    ? `Playing until ${formatDate(active.end_at)}`
    : "Your display is waiting for its next image.";
}

function renderUsers(users, currentUser) {
  const isAdmin = Array.isArray(users);
  userSection.hidden = !isAdmin;
  document.querySelector("#users-nav").hidden = !isAdmin;
  if (!isAdmin) return;
  userList.innerHTML = users.map((user) => `<article class="user-row">
    <div class="user-avatar" aria-hidden="true">${escapeHtml(user.username.slice(0, 1).toUpperCase())}</div>
    <div class="user-identity"><span>${escapeHtml(user.username)}${user.id === currentUser.id ? " (you)" : ""}</span><small>${user.must_change_password ? "Password change required at next sign-in" : "Active account"}</small></div>
    <span class="role-badge ${user.role === "admin" ? "role-admin" : ""}">${user.role === "admin" ? "ADMIN" : "MANAGER"}</span>
    <button class="icon-action user-delete" type="button" data-delete-user="${escapeHtml(user.id)}" aria-label="Delete ${escapeHtml(user.username)}" title="Delete user" ${user.id === currentUser.id ? "disabled" : ""}>×</button>
  </article>`).join("");
}

async function refresh() {
  try {
    const state = await api("/api/state");
    csrfToken = state.csrf_token;
    startPlayerButton.disabled = false;
    renderMedia(state.media, state.schedules);
    renderSchedules(state.schedules, state.media);
    renderNow(state.media, state.schedules);
    renderUsers(state.users, state.current_user);
  } catch (error) {
    if (error.status === 401) {
      window.location.assign("/login");
      return;
    }
    showToast(error.message);
  }
}

startPlayerButton.addEventListener("click", async () => {
  startPlayerButton.disabled = true;
  try {
    const result = await api("/api/player/display-2", { method: "POST" });
    showToast(result.message);
  } catch (error) {
    showToast(error.message);
  } finally {
    startPlayerButton.disabled = false;
  }
});

uploadInput.addEventListener("change", async () => {
  const file = uploadInput.files?.[0];
  if (!file) return;
  const progress = document.querySelector("#upload-progress");
  progress.hidden = false;
  progress.textContent = `Checking ${file.name}…`;
  const form = new FormData();
  form.append("image", file);
  try {
    await api("/api/media", { method: "POST", body: form });
    progress.hidden = true;
    await refresh();
    showToast("Image added to your library.");
  } catch (error) {
    progress.hidden = true;
    showToast(error.message);
  } finally {
    uploadInput.value = "";
  }
});

document.querySelector("#schedule-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  try {
    await api("/api/schedules", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        media_id: mediaSelect.value,
        start_at: new Date(document.querySelector("#schedule-start").value).toISOString(),
        end_at: new Date(document.querySelector("#schedule-end").value).toISOString(),
      }),
    });
    event.target.reset();
    await refresh();
    showToast("Image scheduled.");
  } catch (error) {
    showToast(error.message);
  }
});

userForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  try {
    await api("/api/users", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        username: document.querySelector("#new-username").value,
        password: document.querySelector("#new-user-password").value,
        role: document.querySelector("#new-user-role").value,
      }),
    });
    event.target.reset();
    await refresh();
    showToast("User added. They will be asked to change the temporary password at first sign-in.");
  } catch (error) {
    showToast(error.message);
  }
});

document.addEventListener("click", async (event) => {
  const mediaButton = event.target.closest("[data-delete-media]");
  const scheduleButton = event.target.closest("[data-delete-schedule]");
  const userButton = event.target.closest("[data-delete-user]");
  try {
    if (mediaButton && !mediaButton.disabled) {
      await api(`/api/media/${encodeURIComponent(mediaButton.dataset.deleteMedia)}`, { method: "DELETE" });
      await refresh();
      showToast("Image removed.");
    } else if (scheduleButton) {
      await api(`/api/schedules/${encodeURIComponent(scheduleButton.dataset.deleteSchedule)}`, { method: "DELETE" });
      await refresh();
      showToast("Schedule removed.");
    } else if (userButton && !userButton.disabled) {
      await api(`/api/users/${encodeURIComponent(userButton.dataset.deleteUser)}`, { method: "DELETE" });
      await refresh();
      showToast("User removed.");
    }
  } catch (error) {
    showToast(error.message);
  }
});

document.querySelector("#today-label").textContent = new Date().toLocaleDateString([], {
  weekday: "long", month: "long", day: "numeric",
});
refresh();
setInterval(refresh, 30000);