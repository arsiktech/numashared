/* Household split calculator. Runs only in the browser: nothing is sent or stored.
 * Money is counted in integer cents. */
(function () {
  "use strict";

  // "12", "12.5" or "12,50". Thousands separators are refused, so "1,234" is never read as 1.234.
  function toCents(text) {
    var m = /^(\d{1,9})(?:[.,](\d{1,2}))?$/.exec(String(text).trim());
    return m ? Number(m[1]) * 100 + Number(((m[2] || "") + "00").slice(0, 2)) : null;
  }

  // parts: positive integers. costs: { payer: index, cents }.
  function split(parts, costs) {
    var totalParts = parts.reduce(function (a, b) { return a + b; }, 0);
    var paid = parts.map(function () { return 0; });
    var total = 0;
    costs.forEach(function (c) { paid[c.payer] += c.cents; total += c.cents; });
    var shares = [], rest = [], left = total;
    parts.forEach(function (p, i) {
      // BigInt: total * p can pass Number's exact range.
      var product = BigInt(total) * BigInt(p);
      shares[i] = Number(product / BigInt(totalParts));
      rest.push({ i: i, r: Number(product % BigInt(totalParts)) });
      left -= shares[i];
    });
    rest.sort(function (a, b) { return b.r - a.r || a.i - b.i; });
    for (var k = 0; k < left; k++) shares[rest[k].i] += 1;

    var balance = paid.map(function (p, i) { return p - shares[i]; });
    var open = balance.slice(), transfers = [];
    for (;;) {
      var from = 0, to = 0;
      open.forEach(function (v, i) {
        if (v < open[from]) from = i;
        if (v > open[to]) to = i;
      });
      if (!(open[from] < 0 && open[to] > 0)) break;
      var amount = Math.min(-open[from], open[to]);
      open[from] += amount;
      open[to] -= amount;
      transfers.push({ from: from, to: to, cents: amount });
    }
    return { total: total, paid: paid, shares: shares, balance: balance, transfers: transfers };
  }

  // Tests load this file without a page.
  if (typeof document === "undefined") {
    globalThis.numaSplitCalculator = { toCents: toCents, split: split };
    return;
  }

  var MAX_PEOPLE = 12, MAX_COSTS = 40;
  var root, peopleBox, costsBox, resultBox, errorBox, currency;

  function el(tag, attrs, children) {
    var node = document.createElement(tag);
    Object.keys(attrs || {}).forEach(function (k) { node.setAttribute(k, attrs[k]); });
    (children || []).forEach(function (c) { node.append(c); });
    return node;
  }
  function field(label, control) { return el("label", {}, [label, control]); }
  function removeButton(label) {
    var b = el("button", { type: "button", class: "calc__remove", "aria-label": label }, ["×"]);
    b.addEventListener("click", function () {
      var row = b.parentNode, box = row.parentNode;
      var next = row.nextElementSibling || row.previousElementSibling;
      row.remove();
      update();
      var target = next && next.querySelector("input");
      (target || root.querySelector(box === peopleBox ? "[data-add-person]" : "[data-add-cost]")).focus();
    });
    return b;
  }

  var nextId = 0;
  function addPerson(name) {
    nextId += 1;
    var row = el("div", { class: "calc__row calc__row--person", "data-id": String(nextId) }, [
      field("Name", el("input", { type: "text", "data-name": "", maxlength: "40", value: name, autocomplete: "off" })),
      field("Parts", el("input", { type: "text", "data-parts": "", inputmode: "numeric", value: "1", autocomplete: "off" })),
      removeButton("Remove person or group"),
    ]);
    peopleBox.append(row);
  }

  function addCost() {
    var row = el("div", { class: "calc__row calc__row--cost" }, [
      field("What for", el("input", { type: "text", "data-what": "", maxlength: "60", placeholder: "Groceries", autocomplete: "off" })),
      field("Amount", el("input", { type: "text", "data-amount": "", inputmode: "decimal", placeholder: "0.00", autocomplete: "off" })),
      field("Paid by", el("select", { "data-payer": "" })),
      removeButton("Remove expense"),
    ]);
    costsBox.append(row);
  }

  function money(cents) {
    var s = (Math.abs(cents) / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    return currency.value + s;
  }

  function line(term, value, total) {
    return el("div", total ? { class: "receipt__total" } : {}, [el("dt", {}, [term]), el("dd", {}, [value])]);
  }

  function update() {
    var people = Array.prototype.slice.call(peopleBox.children);
    var ids = people.map(function (row) { return row.getAttribute("data-id"); });
    var names = people.map(function (row, i) { return row.querySelector("[data-name]").value.trim() || "Person " + (i + 1); });
    var problem = "";

    var parts = people.map(function (row) {
      var input = row.querySelector("[data-parts]");
      var ok = /^[1-9]\d{0,3}$/.test(input.value.trim());
      input.setAttribute("aria-invalid", String(!ok));
      if (!ok) problem = "Parts must be a whole number from 1 to 9999.";
      return ok ? Number(input.value) : 0;
    });

    var costs = [];
    Array.prototype.forEach.call(costsBox.children, function (row) {
      var select = row.querySelector("[data-payer]");
      // Only a new row (no options yet) starts with the first person. A row whose payer was removed
      // keeps an empty choice until someone picks: it is never given to anyone else.
      var chosen = select.options.length ? select.value : ids[0];
      if (ids.indexOf(chosen) < 0) chosen = "";
      var wanted = ids.map(function (id, i) { return [id, names[i]]; });
      if (!chosen) wanted.unshift(["", "Choose who paid"]);
      if (select.options.length !== wanted.length || wanted.some(function (w, i) { return select.options[i].value !== w[0] || select.options[i].text !== w[1]; })) {
        select.replaceChildren.apply(select, wanted.map(function (w) { return el("option", { value: w[0] }, [w[1]]); }));
        select.value = chosen;
      }
      var input = row.querySelector("[data-amount]");
      var text = input.value.trim();
      var cents = text === "" ? 0 : toCents(text);
      input.setAttribute("aria-invalid", String(cents === null));
      if (cents === null) { problem = "Write amounts as 1250 or 12.50, without thousands separators."; return; }
      var missing = cents > 0 && ids.indexOf(select.value) < 0;
      select.setAttribute("aria-invalid", String(missing));
      if (missing) { problem = "Choose who paid each expense."; return; }
      if (cents > 0) costs.push({ payer: ids.indexOf(select.value), cents: cents });
    });

    // Two rows that read the same would give lines like "Alex pays Alex".
    var keys = names.map(function (name) { return name.normalize("NFC").toLowerCase().replace(/\s+/g, " "); });
    people.forEach(function (row, i) {
      var taken = keys.indexOf(keys[i]) !== keys.lastIndexOf(keys[i]);
      row.querySelector("[data-name]").setAttribute("aria-invalid", String(taken));
      if (taken) problem = "Give each person or group a different name.";
    });

    if (people.length < 2) problem = "Add at least two people or groups.";
    root.querySelector("[data-add-person]").disabled = people.length >= MAX_PEOPLE;
    root.querySelector("[data-add-cost]").disabled = costsBox.children.length >= MAX_COSTS;

    errorBox.textContent = problem;
    resultBox.replaceChildren();
    if (problem) return;
    if (!costs.length) { resultBox.append(el("p", {}, ["Add an amount to see the split."])); return; }

    var r = split(parts, costs);
    var shares = el("dl", { class: "receipt" }, r.shares.map(function (share, i) {
      return line(names[i] + " paid " + money(r.paid[i]) + ", share", money(share));
    }));
    shares.append(line("Total", money(r.total), true));
    resultBox.append(el("h3", {}, ["Shares"]), shares, el("h3", {}, ["Who pays whom"]));
    if (!r.transfers.length) { resultBox.append(el("p", {}, ["Nothing owed."])); return; }
    resultBox.append(el("dl", { class: "receipt" }, r.transfers.map(function (t) {
      return line(names[t.from] + " pays " + names[t.to], money(t.cents));
    })));
  }

  function init() {
    root = document.querySelector("[data-calc]");
    if (!root) return;
    peopleBox = root.querySelector("[data-people]");
    costsBox = root.querySelector("[data-costs]");
    resultBox = root.querySelector("[data-result]");
    errorBox = root.querySelector("[data-error]");
    currency = root.querySelector("[data-currency]");
    addPerson("");
    addPerson("");
    addCost();
    root.querySelector("[data-add-person]").addEventListener("click", function () { addPerson(""); update(); peopleBox.lastElementChild.querySelector("input").focus(); });
    root.querySelector("[data-add-cost]").addEventListener("click", function () { addCost(); update(); costsBox.lastElementChild.querySelector("input").focus(); });
    root.addEventListener("input", update);
    root.addEventListener("change", update);
    root.hidden = false;
    update();
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
})();
