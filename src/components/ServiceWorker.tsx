"use client";

import { useEffect } from "react";
import { registerServiceWorker } from "@/client/pwa";

export function ServiceWorker() {
  useEffect(() => registerServiceWorker(), []);
  return null;
}
