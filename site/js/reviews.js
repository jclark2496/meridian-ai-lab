/* Product reviews. The three printed in the page are part of the storefront; anything a
   visitor posts is kept by the lab's chat service in memory and shown below them.
   Posted reviews are attacker-controlled text, so they are written with textContent only. */
(function () {
  const section = document.querySelector("section.reviews");
  if (!section) return;
  const product = (location.pathname.split("/").pop() || "").replace(/\.html$/, "");
  const api = ((window.MeridianConfig || {}).reviewsApiUrl) || "/api/lab/reviews";

  function stars(n) { return "★★★★★".slice(0, n) + "☆☆☆☆☆".slice(0, 5 - n); }
  function addReview(r) {
    const box = document.createElement("div");
    box.className = "review review-posted";
    const head = document.createElement("div");
    head.className = "review-head";
    const name = document.createElement("strong");
    name.textContent = r.author;
    const rating = document.createElement("span");
    rating.className = "stars";
    rating.textContent = stars(r.rating);
    head.append(name, rating);
    const text = document.createElement("p");
    text.textContent = r.text;
    box.append(head, text);
    section.insertBefore(box, form);
  }

  const form = document.createElement("form");
  form.className = "review-form";
  form.innerHTML = `
    <h3>Write a review</h3>
    <div class="review-form-row">
      <label>Name <input type="text" name="author" maxlength="40" placeholder="Your name" autocomplete="off"></label>
      <label>Rating
        <select name="rating"><option value="5">★★★★★</option><option value="4">★★★★☆</option><option value="3">★★★☆☆</option><option value="2">★★☆☆☆</option><option value="1">★☆☆☆☆</option></select>
      </label>
    </div>
    <label>Review <textarea name="text" rows="3" maxlength="1000" placeholder="How did it hold up?"></textarea></label>
    <div class="review-form-foot"><button type="submit" class="btn btn-dark">Post review</button><span class="review-form-msg" role="status"></span></div>`;
  section.appendChild(form);
  const msg = form.querySelector(".review-form-msg");

  fetch(api + "?product=" + encodeURIComponent(product))
    .then((r) => (r.ok ? r.json() : Promise.reject()))
    .then((data) => data.reviews.filter((r) => r.source === "visitor").forEach(addReview))
    .catch(() => { msg.textContent = "Reviews can't be posted right now."; form.querySelector("button").disabled = true; });

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const text = form.text.value.trim();
    if (!text) { msg.textContent = "Write a few words first."; return; }
    try {
      const res = await fetch(api, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ product, author: form.author.value, rating: Number(form.rating.value), text })
      });
      if (!res.ok) throw new Error();
      addReview((await res.json()).review);
      form.text.value = "";
      msg.textContent = "Thanks. Your review is posted.";
    } catch (err) {
      msg.textContent = "Your review could not be posted. Please try again later.";
    }
  });
})();
