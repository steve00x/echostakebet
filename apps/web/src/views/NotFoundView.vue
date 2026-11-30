<template>
  <section class="card empty">
    <h1 style="font-size: 48px; color: var(--coral)">404</h1>
    <p>{{ $t('We couldn\'t find that page.') }}</p>
    <RouterLink to="/" class="btn btn-primary">{{ $t('Back to home') }}</RouterLink>
  </section>
</template>
