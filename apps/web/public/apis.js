// The catalog of APIs on sale, and the forms an API's owner lists and manages one with.
// Everything a lister wrote is put on the page as text, never as markup.
(() => {
  const $ = id => document.getElementById(id);
  const el = (tag, className, text) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  };
  const say = (message, kind) => {
    const status = $("status");
    status.hidden = !message;
    status.textContent = message || "";
    if (kind) status.dataset.kind = kind;
    else delete status.dataset.kind;
    if (message) status.scrollIntoView({ block: "nearest" });
  };
  const api = async (method, path, { token, body } = {}) => {
    const response = await fetch(path, {
      method,
      headers: {
        ...(body ? { "content-type": "application/json" } : {}),
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    let data = {};
    try {
      data = await response.json();
    } catch {
      // An answer that is not JSON is an error with nothing to add.
    }
    return { ok: response.ok, status: response.status, data };
  };
  const problem = result => result.data.message || "That did not work. Try again shortly.";

  document.addEventListener("click", event => {
    const button = event.target.closest("[data-copy]");
    if (!button) return;
    const source = document.getElementById(button.dataset.copy);
    if (!source) return;
    void navigator.clipboard.writeText(source.textContent || "").then(() => {
      const label = button.textContent;
      button.textContent = "Copied";
      setTimeout(() => (button.textContent = label), 1500);
    });
  });

  const loadCatalog = async () => {
    const box = $("catalog");
    const result = await api("GET", "/v1/gw").catch(() => undefined);
    box.replaceChildren();
    if (!result || !result.ok) return void box.append(el("p", "fine", "The list could not be loaded. Try again shortly."));
    if (result.data.listing) $("fee").textContent = result.data.listing.fee;
    else $("list").hidden = $("manage").hidden = true;
    const apis = Array.isArray(result.data.apis) ? result.data.apis : [];
    if (!apis.length) return void box.append(el("p", "fine", "Nothing is listed yet. Yours could be the first."));
    for (const item of apis) {
      const card = el("section", "card");
      card.append(el("span", "label", item.listedBy === "owner" ? "Listed by its owner" : "Resold by this seller"));
      card.append(el("h3", "", String(item.name)));
      if (item.about) card.append(el("p", "", String(item.about)));
      const prices = Array.isArray(item.packs)
        ? item.packs.map(pack => `${pack.calls} calls for ${pack.price} USDT`).join(" · ")
        : `On this seller's packs, ${item.callsPerRequest > 1 ? `${item.callsPerRequest} calls` : "1 call"} a request`;
      card.append(el("p", "", prices));
      if (item.upstream) card.append(el("p", "fine", `Calls go to ${item.upstream}`));
      const address = el("code", "addr", `${location.origin}${item.path}`);
      const actions = el("div", "actions");
      const copy = el("button", "btn md", "Copy address");
      copy.type = "button";
      actions.append(copy);
      card.append(address, actions);
      copy.addEventListener("click", () => {
        void navigator.clipboard.writeText(address.textContent).then(() => {
          copy.textContent = "Copied";
          setTimeout(() => (copy.textContent = "Copy address"), 1500);
        });
      });
      box.append(card);
    }
  };

  /** The listing being managed: kept in this page's memory only. */
  let current;
  const show = listing => {
    $("managed").hidden = false;
    $("m-status").textContent = { pending: "Waiting for proof", live: "On sale", paused: "Paused", removed: "Removed" }[listing.status] || listing.status;
    $("m-prices").textContent = (listing.packs || [])
      .map(pack => `${pack.calls} calls: you get ${pack.yourPrice}, buyers pay ${pack.buyerPays}`)
      .join(" · ");
    const earned = listing.earnings;
    $("m-earned").textContent = earned
      ? `${earned.packsSold} packs sold · ${earned.paidOut} ${earned.token} paid to you · ${earned.onItsWay} on its way`
      : "";
    $("m-verify").hidden = listing.status !== "pending";
    $("m-pause").hidden = listing.status !== "live" && listing.status !== "paused";
    $("m-pause").textContent = listing.status === "paused" ? "Put back on sale" : "Pause";
    $("m-remove").hidden = listing.status === "removed";
    if (listing.status === "pending" && listing.proof) {
      say(`Serve "${listing.proof.content}" at ${listing.proof.url}, then check the domain.`);
    }
  };
  const open = async () => {
    const result = await api("GET", `/v1/listings/${encodeURIComponent(current.name)}`, { token: current.token });
    if (!result.ok) return say(problem(result), "error");
    say("");
    show(result.data);
  };
  const verify = async () => {
    say("Looking at your domain…");
    const result = await api("POST", `/v1/listings/${encodeURIComponent(current.name)}/verify`, { token: current.token });
    if (!result.ok) return say(problem(result), "error");
    say("Proven. Your API is on sale.", "ok");
    $("listed").hidden = true;
    await Promise.all([open(), loadCatalog()]);
  };

  $("list-form").addEventListener("submit", async event => {
    event.preventDefault();
    $("list-submit").disabled = true;
    const name = $("l-name").value.trim();
    const result = await api("POST", "/v1/listings", {
      body: {
        name,
        baseUrl: $("l-base").value.trim(),
        header: $("l-header").value.trim(),
        payoutAddress: $("l-payout").value.trim(),
        packs: [{ calls: Number($("l-calls").value), price: $("l-price").value.trim() }],
        about: $("l-about").value.trim(),
      },
    }).catch(() => ({ ok: false, data: {} }));
    $("list-submit").disabled = false;
    if (!result.ok) return say(problem(result), "error");
    current = { name, token: result.data.manageToken };
    $("l-header").value = "";
    $("list-form").hidden = true;
    $("listed").hidden = false;
    $("listed-token").textContent = result.data.manageToken;
    $("listed-proof").textContent = result.data.proof.content;
    $("listed-url").textContent = result.data.proof.url;
    $("m-name").value = name;
    $("m-token").value = result.data.manageToken;
    say("Listed, not yet on sale. Save the token, then prove the domain.", "ok");
  });
  $("listed-verify").addEventListener("click", () => void verify());

  $("manage-form").addEventListener("submit", event => {
    event.preventDefault();
    current = { name: $("m-name").value.trim(), token: $("m-token").value.trim() };
    void open();
  });
  $("m-verify").addEventListener("click", () => void verify());
  $("m-pause").addEventListener("click", async () => {
    const paused = $("m-pause").textContent === "Pause";
    const result = await api("PATCH", `/v1/listings/${encodeURIComponent(current.name)}`, { token: current.token, body: { paused } });
    if (!result.ok) return say(problem(result), "error");
    say(paused ? "Paused. Packs already bought still work." : "Back on sale.", "ok");
    await Promise.all([open(), loadCatalog()]);
  });
  let armed = false;
  $("m-remove").addEventListener("click", async () => {
    if (!armed) {
      armed = true;
      $("m-remove").textContent = "Remove for good?";
      setTimeout(() => {
        armed = false;
        $("m-remove").textContent = "Remove listing";
      }, 5000);
      return;
    }
    const result = await api("DELETE", `/v1/listings/${encodeURIComponent(current.name)}`, { token: current.token });
    if (!result.ok) return say(problem(result), "error");
    say("Removed. Packs already bought are still served and paid to you.", "ok");
    $("managed").hidden = true;
    await loadCatalog();
  });

  void loadCatalog();
})();
