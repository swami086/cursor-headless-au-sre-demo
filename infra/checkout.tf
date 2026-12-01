# PgBouncer pool sizing for checkout-service (comment-preserving fixture)
resource "pgbouncer_pool" "checkout_db" {
  name            = "checkout_db"
  max_client_conn = 200
  // reserved headroom for other services
  reserved_other_services = 40
}

resource "kubernetes_deployment" "checkout_service" {
  replicas = 3
  /* stateless checkout tier */
}
