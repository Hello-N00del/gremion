// Show/hide button for the password fields of this theme (issue 222).
//
// The button is rendered with `hidden` and appears only when this file runs, so without JavaScript the
// page is a plain password form. The parent theme's passwordVisibility.js is not used here: it neither
// reveals a hidden button nor hides the text again when the form is sent.
;(function () {
  document.querySelectorAll('button[data-password-toggle]').forEach(function (button) {
    var input = document.getElementById(button.getAttribute('aria-controls'))
    if (!input) return

    function show(visible) {
      var start = input.selectionStart
      var end = input.selectionEnd
      var direction = input.selectionDirection
      input.type = visible ? 'text' : 'password'
      input.setSelectionRange(start, end, direction)
      button.setAttribute('aria-label', visible ? button.dataset.labelHide : button.dataset.labelShow)
      button.classList.toggle('is-shown', visible)
    }

    // A click or tap leaves focus and cursor in the field.
    button.addEventListener('mousedown', function (event) {
      event.preventDefault()
    })
    button.addEventListener('click', function () {
      show(input.type === 'password')
    })
    if (input.form) {
      input.form.addEventListener('submit', function () {
        show(false)
      })
    }

    button.hidden = false
    button.parentElement.classList.add('auth-password-ready')
  })
})()
