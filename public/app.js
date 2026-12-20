const state = { user: null, csrfToken: null, plans: [], movies: [], toastTimer: null, registering: false };
const $ = (selector) => document.querySelector(selector);
const formatMoney = (amount) => `${new Intl.NumberFormat("mn-MN").format(amount)}₮`;
const formatDate = (value) => value ? new Intl.DateTimeFormat("mn-MN", { year: "numeric", month: "long", day: "numeric" }).format(new Date(value)) : "Хугацаагүй";
const planNames = { free: "Үнэгүй", premium: "Премиум", vip: "VIP" };
const statusNames = { pending: "Хүлээгдэж байна", successful: "Амжилттай", failed: "Амжилтгүй" };
const accessNames = { free: "ҮНЭГҮЙ", premium: "ПРЕМИУМ", vip: "VIP" };

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (character) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  })[character]);
}

async function api(path, options = {}) {
  const headers = { ...(options.body ? { "content-type": "application/json" } : {}), ...(options.headers || {}) };
  if (state.csrfToken && !["GET", "HEAD"].includes(options.method || "GET")) headers["x-csrf-token"] = state.csrfToken;
  const response = await fetch(path, { ...options, headers, credentials: "same-origin" });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || "Хүсэлтийг гүйцэтгэх боломжгүй байна.");
  return data;
}

function notify(message) {
  const toast = $("#toast");
  toast.textContent = message;
  toast.classList.add("show");
  clearTimeout(state.toastTimer);
  state.toastTimer = setTimeout(() => toast.classList.remove("show"), 3200);
}

function renderPlans() {
  $("#plans-grid").innerHTML = state.plans.map((plan) => {
    const featured = plan.id === "premium";
    const planClass = plan.id === "vip" ? "vip-plan" : "";
    const price = plan.price === 0 ? "0" : new Intl.NumberFormat("mn-MN").format(plan.price);
    const buttonText = state.user?.subscription?.planId === plan.id ? "Таны одоогийн багц" : plan.id === "free" ? "Үнэгүй эхлэх" : "Багц сонгох";
    return `<article class="plan-card ${featured ? "featured" : ""} ${planClass}">
      ${featured ? '<span class="plan-badge">СОНГОЛТТОЙ</span>' : ""}
      <div class="plan-label">${escapeHtml(plan.id === "vip" ? "ДЭЭД ЭРХ" : plan.id === "premium" ? "ХАМГИЙН ТҮГЭЭМЭЛ" : "ЭХЛЭЛ")}</div>
      <h3>${escapeHtml(plan.name)}</h3>
      <p class="plan-description">${escapeHtml(plan.description)}</p>
      <div class="plan-price"><strong>${price}</strong><span>₮ / ${escapeHtml(plan.period)}</span></div>
      <ul class="plan-features">${plan.features.map((feature) => `<li>${escapeHtml(feature)}</li>`).join("")}</ul>
      <button class="button ${featured ? "button-gold" : "button-outline"}" type="button" data-plan="${escapeHtml(plan.id)}">${escapeHtml(buttonText)}</button>
    </article>`;
  }).join("");
  $("#plans-grid").querySelectorAll("[data-plan]").forEach((button) => {
    button.addEventListener("click", () => selectPlan(button.dataset.plan));
  });
}

function renderMovies() {
  $("#movie-grid").innerHTML = state.movies.map((movie) => `<article class="movie-card">
    <div class="movie-poster ${escapeHtml(movie.color)}" aria-label="${escapeHtml(movie.title)} киноны зураг">
      <span class="poster-symbol">${escapeHtml(movie.symbol)}</span>
      <span class="movie-lock">${movie.locked ? `🔒 ${escapeHtml(accessNames[movie.access])}` : escapeHtml(accessNames[movie.access])}</span>
    </div>
    <div class="movie-meta"><h3>${escapeHtml(movie.title)}</h3><span class="movie-tag">${escapeHtml(accessNames[movie.access])}</span></div>
    <div class="movie-subline">${escapeHtml(movie.genre)} · ${escapeHtml(movie.year)}</div>
    <button class="movie-watch" type="button" data-movie="${escapeHtml(movie.id)}">${movie.locked ? "Эрхээ ахиулах ↗" : "Үзэх ↗"}</button>
  </article>`).join("");
  $("#movie-grid").querySelectorAll("[data-movie]").forEach((button) => {
    button.addEventListener("click", async () => {
      const movie = state.movies.find((item) => item.id === button.dataset.movie);
      if (movie?.locked) {
        $("#plans").scrollIntoView({ behavior: "smooth" });
        return;
      }
      if (!state.user) {
        openAuth();
        return;
      }
      try {
        const result = await api(`/api/movies/${encodeURIComponent(button.dataset.movie)}/watch`);
        notify(result.error || "Кино тоглуулагч холбогдоогүй байна.");
      } catch (error) {
        notify(error.message);
      }
    });
  });
}

function renderSession() {
  const user = state.user;
  $("#auth-button").textContent = user ? "Гарах" : "Нэвтрэх";
  $("#account-nav").hidden = !user;
  $("#account").hidden = !user;
  $("#admin").hidden = user?.role !== "admin";
  $("#member-chip").hidden = !user;
  if (user) {
    const planId = user.subscription.planId;
    $("#member-chip").textContent = `${planNames[planId]} гишүүн`;
    $("#membership-card").innerHTML = `<div class="card-topline"><h3>Одоогийн эрх</h3><span class="status-pill status-active">● ИДЭВХТЭЙ</span></div>
      <div class="membership-plan">${escapeHtml(planNames[planId] || "Үнэгүй")}${user.subscription.planId === "vip" ? " ★" : ""}</div>
      <div class="membership-expiry">${user.subscription.expiresAt ? `Дуусах огноо: ${escapeHtml(formatDate(user.subscription.expiresAt))}` : "Төлбөртэй эрх сонгоогүй"}</div>
      ${planId === "vip" ? '<span class="membership-vip">✦ VIP ГИШҮҮН</span>' : ""}`;
  }
  renderPlans();
  renderMovies();
}

async function loadDashboard() {
  const data = await api("/api/dashboard");
  state.user = data.user;
  $("#payment-list").innerHTML = data.payments.length ? data.payments.map((payment) => `<div class="payment-row">
    <div><strong>${escapeHtml(planNames[payment.planId])} багц · ${escapeHtml(formatDate(payment.createdAt))}</strong><small>${payment.gatewayReference ? `Гүйлгээ: ${escapeHtml(payment.gatewayReference)}` : "Төлбөрийн хүсэлт"}</small></div>
    <div class="payment-total"><strong>${escapeHtml(formatMoney(payment.amount))}</strong><small class="status-pill status-${escapeHtml(payment.status)}">${escapeHtml(statusNames[payment.status])}</small></div>
  </div>`).join("") : '<div class="empty-state">Одоогоор төлбөрийн түүх алга.</div>';
  renderSession();
  if (state.user.role === "admin") await loadAdmin();
}

async function loadAdmin() {
  const data = await api("/api/admin/payments");
  const counts = Object.fromEntries(data.counts.map((item) => [item.status, item.count]));
  $("#admin-summary").innerHTML = `<div class="summary-item"><span>Хүлээгдэж буй</span><strong>${counts.pending || 0}</strong></div>
    <div class="summary-item"><span>Амжилттай</span><strong>${counts.successful || 0}</strong></div>
    <div class="summary-item"><span>Амжилтгүй</span><strong>${counts.failed || 0}</strong></div>`;
  $("#admin-payments").innerHTML = data.payments.length ? data.payments.map((payment) => `<tr>
    <td>${escapeHtml(payment.name)}<br><span class="muted-label">${escapeHtml(payment.email)}</span></td>
    <td>${escapeHtml(planNames[payment.planId])}</td>
    <td>${escapeHtml(formatMoney(payment.amount))}</td>
    <td><span class="status-pill status-${escapeHtml(payment.status)}">${escapeHtml(statusNames[payment.status])}</span></td>
    <td>${payment.status === "pending" ? `<div class="admin-actions"><button class="approve-button" type="button" data-review="${escapeHtml(payment.id)}" data-status="successful">Шалгаж батлах</button><button class="fail-button" type="button" data-review="${escapeHtml(payment.id)}" data-status="failed">Амжилтгүй</button></div>` : `<span class="muted-label">${escapeHtml(payment.gatewayReference || "—")}</span>`}</td>
  </tr>`).join("") : '<tr><td colspan="5" class="empty-state">Төлбөрийн хүсэлт алга.</td></tr>';
  $("#admin-payments").querySelectorAll("[data-review]").forEach((button) => {
    button.addEventListener("click", () => reviewPayment(button.dataset.review, button.dataset.status));
  });
  $("#admin-subscriptions").innerHTML = data.subscriptions.length ? data.subscriptions.map((subscription) => `<tr>
    <td>${escapeHtml(subscription.name)}<br><span class="muted-label">${escapeHtml(subscription.email)}</span></td>
    <td>${escapeHtml(planNames[subscription.plan_id])}</td>
    <td>${escapeHtml(formatDate(subscription.expires_at))}</td>
    <td><span class="status-pill status-active">Идэвхтэй</span></td>
    <td><div class="admin-actions"><button class="fail-button" type="button" data-cancel-subscription="${escapeHtml(subscription.id)}">Цуцлах</button></div></td>
  </tr>`).join("") : '<tr><td colspan="5" class="empty-state">Идэвхтэй бүртгэлтэй гишүүнчлэл алга.</td></tr>';
  $("#admin-subscriptions").querySelectorAll("[data-cancel-subscription]").forEach((button) => {
    button.addEventListener("click", () => cancelSubscription(button.dataset.cancelSubscription));
  });
}

async function refreshSession() {
  const data = await api("/api/session");
  state.user = data.user;
  state.csrfToken = data.csrfToken;
  renderSession();
  if (state.user) await loadDashboard();
}

function openAuth(registering = false) {
  state.registering = registering;
  $("#auth-message").textContent = "";
  updateAuthDialog();
  $("#auth-dialog").showModal();
}

function updateAuthDialog() {
  $("#name-field").hidden = !state.registering;
  $("#auth-title").textContent = state.registering ? "Бүртгэл үүсгэх" : "Тавтай морил";
  $("#auth-intro").textContent = state.registering ? "Үнэгүй гишүүнчлэлээ үүсгээд киноны ертөнцөд нэгдээрэй." : "Киноны ертөнцөд нэвтрэхийн тулд бүртгэлдээ орно уу.";
  $("#auth-submit").textContent = state.registering ? "Бүртгүүлэх" : "Нэвтрэх";
  $("#toggle-auth").textContent = state.registering ? "Бүртгэлтэй юу? Нэвтрэх" : "Шинэ хэрэглэгч үү? Бүртгүүлэх";
  $("#auth-form").elements.password.autocomplete = state.registering ? "new-password" : "current-password";
  $("#auth-form").elements.name.required = state.registering;
}

async function selectPlan(planId) {
  if (!state.user) {
    openAuth();
    return;
  }
  try {
    const result = await api("/api/subscriptions", { method: "POST", body: JSON.stringify({ planId }) });
    if (result.payment) {
      $("#payment-reference").textContent = `Хүсэлтийн дугаар: ${result.payment.id.slice(0, 12).toUpperCase()}`;
      $("#payment-amount").textContent = formatMoney(result.payment.amount);
      $("#payment-instructions").textContent = result.instructions;
      $("#payment-status").textContent = statusNames[result.payment.status];
      $("#payment-dialog").showModal();
      await loadDashboard();
    } else {
      await loadDashboard();
      notify("Үнэгүй гишүүнчлэл идэвхжлээ.");
      $("#account").scrollIntoView({ behavior: "smooth" });
    }
  } catch (error) {
    notify(error.message);
  }
}

async function reviewPayment(paymentId, status) {
  let gatewayReference = "";
  let note = "";
  if (status === "successful") {
    gatewayReference = window.prompt("Банк эсвэл төлбөрийн gateway дээр баталгаажуулсан гүйлгээний дугаарыг оруулна уу.");
    if (!gatewayReference?.trim()) return;
    note = window.prompt("Төлбөрийг ямар эх сурвалжаар нягталсан бэ?") || "";
  } else {
    note = window.prompt("Амжилтгүй болгосон шалтгааныг тэмдэглэнэ үү.") || "";
  }
  if (!note.trim()) {
    notify("Баталгаажуулалтын тэмдэглэл шаардлагатай.");
    return;
  }
  try {
    await api(`/api/admin/payments/${encodeURIComponent(paymentId)}`, {
      method: "PATCH",
      body: JSON.stringify({ status, gatewayReference, note })
    });
    await Promise.all([loadAdmin(), loadDashboard()]);
    notify(status === "successful" ? "Төлбөр баталгаажиж, гишүүнчлэл идэвхжлээ." : "Төлбөр амжилтгүй гэж тэмдэглэгдлээ.");
  } catch (error) {
    notify(error.message);
  }
}

async function cancelSubscription(subscriptionId) {
  if (!window.confirm("Гишүүнчлэлийг цуцлахад үзэх эрх шууд хаагдана. Банкны буцаалт автоматаар хийгдэхгүй. Үргэлжлүүлэх үү?")) return;
  const note = window.prompt("Цуцалсан шалтгааныг тэмдэглэнэ үү.") || "";
  if (!note.trim()) {
    notify("Цуцлах шалтгаан шаардлагатай.");
    return;
  }
  try {
    await api(`/api/admin/subscriptions/${encodeURIComponent(subscriptionId)}`, {
      method: "PATCH",
      body: JSON.stringify({ status: "cancelled", note })
    });
    await loadDashboard();
    notify("Гишүүнчлэл цуцлагдлаа.");
  } catch (error) {
    notify(error.message);
  }
}

$("#auth-button").addEventListener("click", async () => {
  if (!state.user) return openAuth();
  try {
    await api("/api/auth/logout", { method: "POST", body: "{}" });
    state.user = null;
    state.csrfToken = null;
    $("#payment-list").innerHTML = "";
    renderSession();
    notify("Системээс гарлаа.");
  } catch (error) {
    notify(error.message);
  }
});

$("#auth-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  $("#auth-message").textContent = "";
  const form = new FormData(event.currentTarget);
  const payload = {
    email: form.get("email"),
    password: form.get("password"),
    ...(state.registering ? { name: form.get("name") } : {})
  };
  try {
    const result = await api(`/api/auth/${state.registering ? "register" : "login"}`, { method: "POST", body: JSON.stringify(payload) });
    state.user = result.user;
    state.csrfToken = result.csrfToken;
    $("#auth-dialog").close();
    await loadDashboard();
    notify(state.registering ? "Бүртгэл амжилттай үүслээ." : "Амжилттай нэвтэрлээ.");
  } catch (error) {
    $("#auth-message").textContent = error.message;
  }
});

$("#toggle-auth").addEventListener("click", () => {
  state.registering = !state.registering;
  $("#auth-message").textContent = "";
  updateAuthDialog();
});
$("#close-auth").addEventListener("click", () => $("#auth-dialog").close());
$("#close-payment").addEventListener("click", () => $("#payment-dialog").close());
$("#payment-done").addEventListener("click", () => $("#payment-dialog").close());
$("#refresh-account").addEventListener("click", async () => {
  try { await loadDashboard(); notify("Мэдээлэл шинэчлэгдлээ."); }
  catch (error) { notify(error.message); }
});
$("#account-nav").addEventListener("click", (event) => {
  event.preventDefault();
  $("#account").scrollIntoView({ behavior: "smooth" });
});

async function initialize() {
  try {
    const [plans, movies] = await Promise.all([api("/api/plans"), api("/api/movies")]);
    state.plans = plans.plans;
    state.movies = movies.movies;
    await refreshSession();
  } catch (error) {
    notify(error.message);
  }
}

initialize();
