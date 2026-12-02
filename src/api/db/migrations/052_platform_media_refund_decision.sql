-- Platform media fact-error remedy binds the original paid order/refund only.
CREATE TABLE platform_media_refund_decisions (
 id text PRIMARY KEY, tenant_id text NOT NULL, owner_id text NOT NULL, order_id text NOT NULL,
 ticket_id text NOT NULL, manifest_id text NOT NULL, refund_id text NOT NULL,
 request_hash text NOT NULL CHECK(request_hash ~ '^[a-f0-9]{64}$'),
 evidence_hash text NOT NULL CHECK(evidence_hash ~ '^[a-f0-9]{64}$'),
 issue_code text NOT NULL CHECK(issue_code IN ('PRODUCT_VISUAL_FACT','SPOKEN_PRODUCT_FACT','EMBEDDED_CAPTION_FACT')),
 evidence jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
 FOREIGN KEY(tenant_id,owner_id) REFERENCES users(tenant_id,id),
 FOREIGN KEY(tenant_id,order_id) REFERENCES orders(tenant_id,id),
 FOREIGN KEY(tenant_id,ticket_id) REFERENCES support_tickets(tenant_id,id),
 FOREIGN KEY(tenant_id,manifest_id) REFERENCES delivery_manifests(tenant_id,id),
 FOREIGN KEY(tenant_id,refund_id) REFERENCES refunds(tenant_id,id),
 UNIQUE(order_id),UNIQUE(ticket_id),UNIQUE(tenant_id,id)
);
CREATE TRIGGER immutable_platform_media_refund BEFORE UPDATE OR DELETE ON platform_media_refund_decisions
 FOR EACH ROW EXECUTE FUNCTION ypcc_reject_mutation();
