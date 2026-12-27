// public/password-policy.js

(function () {

  function rules(password, confirm) {
    return [
      [
        "At least 10 characters",
        Array.from(password).length >= 10
      ],
      [
        "At least one uppercase letter",
        /[A-Z]/.test(password)
      ],
      [
        "At least one lowercase letter",
        /[a-z]/.test(password)
      ],
      [
        "At least one number",
        /[0-9]/.test(password)
      ],
      [
        "Within maximum password length",
        password.length > 0 &&
        new TextEncoder().encode(password).length <= 72
      ],
      [
        "Passwords match",
        password.length > 0 &&
        password === confirm
      ]
    ];
  }

  function bind(password, confirm, list) {

    function update() {
      list.replaceChildren();

      for (const [label, met] of rules(
        password.value,
        confirm.value
      )) {
        const li = document.createElement("li");

        li.dataset.met = String(met);

        li.textContent =
          (met ? "✓ " : "○ ") + label;

        list.appendChild(li);
      }
    }

    password.addEventListener("input", update);
    confirm.addEventListener("input", update);

    update();

    return {
      update,

      valid: () =>
        rules(
          password.value,
          confirm.value
        ).every(([, met]) => met)
    };
  }

  window.TeeRadarPasswords = {
    bind
  };

})();
