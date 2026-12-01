resource "google_redis_instance" "cart_cache" {
  maxmemory_mb       = 4096
  reserved_system_mb = 512 # cart redis ceiling
}

resource "kubernetes_deployment" "cart_service" {
  replicas = 4
}
