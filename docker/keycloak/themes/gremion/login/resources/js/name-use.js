// Says beside the first and last name fields who sees the names.
//
// The pages that ask for the names (first sign-in, "update profile") come from the parent theme keycloak.v2.
// theme.properties loads this file into the head of those pages, so it waits for the fields. On a page without
// them it does nothing; without JavaScript the page is the parent's, without the sentence.
//
// The two sentences are the ones of the web app's profile settings (settings.profile.name.help).
;(function () {
  var SENTENCE = {
    de: 'Andere Mitglieder sehen deinen Vor- und Nachnamen, zum Beispiel in Protokollen, Anwesenheitslisten und Mitgliederlisten.',
    en: 'Other members see your first and last name, for example in minutes, attendance lists and member lists.',
  }
  var ID = 'gremion-name-use'

  function add() {
    var fields = [document.getElementById('firstName'), document.getElementById('lastName')].filter(Boolean)
    if (fields.length === 0 || document.getElementById(ID)) return

    var sentence = document.createElement('p')
    sentence.id = ID
    sentence.className = 'pf-v5-c-helper-text'
    sentence.textContent = /^en/i.test(document.documentElement.lang) ? SENTENCE.en : SENTENCE.de
    // Before the whole form group of the first field, so it is read before the label.
    ;(fields[0].closest('.pf-v5-c-form__group') || fields[0]).before(sentence)

    fields.forEach(function (field) {
      var earlier = field.getAttribute('aria-describedby')
      field.setAttribute('aria-describedby', earlier ? earlier + ' ' + ID : ID)
    })
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', add)
  else add()
})()
