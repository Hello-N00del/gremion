<#-- Gremion v4 login theme — self-contained (no template.ftl import) so the
     custom auth-card markup is exact. Keycloak still injects the full model:
     url, realm, message, messagesPerField, social, login, auth, locale.
     Copy lives in messages(.de).properties (msg keys), not the markup. -->
<!DOCTYPE html>
<html lang="${(locale.currentLanguageTag)!'de'}">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${msg("gremionLoginTitle")} · ${(realm.displayName)!'Gremion'}</title>
  <link rel="stylesheet" href="${url.resourcesPath}/css/gremion.v2.css">
  <link rel="stylesheet" href="${url.resourcesPath}/css/password-toggle.css">
  <script src="${url.resourcesPath}/js/password-toggle.js" defer></script>
</head>
<body class="auth-body">
  <div class="auth-bg"></div>
  <div class="auth-wrap">
    <div class="auth-brand">
      <div class="logo">${msg("gremionLogoLetter")}</div>
      <div>
        <div class="n">${(realm.displayName)!'Gremion'}</div>
        <div class="s">${msg("gremionBrandSub")}</div>
      </div>
    </div>

    <div class="auth-card">
      <div class="auth-head">
        <h1>${msg("gremionLoginTitle")}</h1>
        <p>${msg("gremionLoginSubtitle")}</p>
      </div>

      <#if message?has_content>
        <div class="auth-alert auth-alert-${message.type}">
          <span class="ic"><#if message.type = 'success'>✓<#elseif message.type = 'info'>i<#else>!</#if></span>
          <span>${message.summary}</span>
        </div>
      </#if>

      <#if realm.password>
        <form class="auth-form" action="${url.loginAction}" method="post">
          <#if !(usernameHidden!false)>
            <div class="auth-field">
              <label for="username">${msg("usernameOrEmail")}</label>
              <input id="username" name="username" class="auth-input" type="text"
                     value="${(login.username)!''}" autocomplete="username" autofocus
                     placeholder="${msg("gremionUsernamePlaceholder")}"
                     aria-invalid="<#if messagesPerField.existsError('username','password')>true</#if>"/>
            </div>
          </#if>

          <div class="auth-field">
            <label for="password">${msg("password")}<#if realm.resetPasswordAllowed><a href="${url.loginResetCredentialsUrl}">${msg("doForgotPassword")}</a></#if></label>
            <div class="auth-password">
              <input id="password" name="password" class="auth-input" type="password"
                     autocomplete="current-password" autocapitalize="off" spellcheck="false"
                     placeholder="••••••••••••"
                     aria-invalid="<#if messagesPerField.existsError('username','password')>true</#if>"/>
              <#-- Stays hidden unless js/password-toggle.js runs: without JavaScript there is no dead button. -->
              <button type="button" class="auth-reveal" data-password-toggle aria-controls="password" hidden
                      aria-label="${msg("gremionShowPassword")}"
                      data-label-show="${msg("gremionShowPassword")}" data-label-hide="${msg("gremionHidePassword")}">
                <svg class="ic-show" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>
                <svg class="ic-hide" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19m-6.72-1.07a3 3 0 1 1-4.24-4.24"/><line x1="1" y1="1" x2="23" y2="23"/></svg>
              </button>
            </div>
          </div>

          <#if realm.rememberMe && !(usernameHidden!false)>
            <label class="auth-check">
              <input type="checkbox" name="rememberMe" <#if login.rememberMe??>checked</#if>/> ${msg("rememberMe")}
            </label>
          </#if>

          <#if auth?? && auth.selectedCredential?has_content>
            <input type="hidden" name="credentialId" value="${auth.selectedCredential}"/>
          </#if>

          <button class="auth-btn" type="submit" name="login">${msg("doLogIn")} <span class="arr">→</span></button>
        </form>
      </#if>

      <#if realm.password && social?? && social.providers?? && social.providers?has_content>
        <div class="auth-divider">${msg("gremionOr")}</div>
        <#list social.providers as p>
          <a class="auth-idp" href="${p.loginUrl}">
            <span class="badge">${(p.displayName?upper_case)?substring(0,1)}</span>
            <span>${p.displayName}</span>
            <span class="chev">→</span>
          </a>
        </#list>
      </#if>

      <#if realm.password && realm.registrationAllowed && !registrationDisabled??>
        <a class="auth-back" href="${url.registrationUrl}">${msg("gremionRegister")}</a>
      </#if>
    </div>

    <#include "portal-back.ftl">
    <div class="auth-foot">
      <a href="/legal/impressum">${msg("gremionImprint")}</a><span class="sep">·</span>
      <a href="/legal/datenschutz">${msg("gremionPrivacy")}</a>
    </div>
    <div class="auth-secured">${msg("gremionSecured")} ${realm.name}</div>
  </div>
</body>
</html>
