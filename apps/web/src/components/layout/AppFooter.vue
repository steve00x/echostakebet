<template>
  <footer class="footer">
    <div class="age">18+</div>
    <p>
      <strong>EchoStake is a demonstration platform.</strong> All balances, deposits and withdrawals are simulated and have no
      monetary value. Fixtures and teams are fictional.
    </p>
    <p class="muted">
      Gambling can be addictive. Set limits and take breaks from
      <RouterLink to="/account/responsible-gaming">Responsible gaming</RouterLink>.
    </p>
    <nav class="links" aria-label="Legal">
      <RouterLink to="/legal/terms">Terms</RouterLink>
      <RouterLink to="/legal/privacy">Privacy</RouterLink>
      <RouterLink to="/legal/responsible-gaming">Responsible gaming</RouterLink>
      <RouterLink to="/legal/rules">Betting rules</RouterLink>
      <RouterLink to="/promotions">Promotions</RouterLink>
    </nav>
    <p class="muted small">© {{ new Date().getFullYear() }} EchoStake (demo)</p>
  </footer>
</template>

<style scoped>
.footer {
  margin-top: 28px;
  padding: 20px 4px 8px;
  border-top: 1px solid var(--border);
  font-size: var(--fs-sm);
}
.age {
  display: inline-grid;
  place-items: center;
  width: 36px;
  height: 36px;
  border-radius: 50%;
  border: 2px solid var(--danger);
  color: var(--danger);
  font-weight: 800;
  margin-bottom: 10px;
}
.links {
  display: flex;
  flex-wrap: wrap;
  gap: 6px 16px;
  margin: 10px 0;
}
.links a,
.footer p a {
  color: var(--coral);
}
</style>
