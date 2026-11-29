-- CreateEnum
CREATE TYPE "PolicyStatus" AS ENUM ('PENDING', 'PROCESSING', 'ACTIVE', 'REJECTED', 'CANCELLED');

-- AlterTable
ALTER TABLE "quotes" ADD COLUMN     "renewal_of_id" UUID;

-- CreateTable
CREATE TABLE "policies" (
    "id" UUID NOT NULL,
    "quote_id" UUID NOT NULL,
    "result_id" UUID NOT NULL,
    "customer_id" UUID NOT NULL,
    "broker_id" UUID NOT NULL,
    "provider_id" UUID NOT NULL,
    "requested_by_id" UUID NOT NULL,
    "idempotency_key" TEXT NOT NULL,
    "status" "PolicyStatus" NOT NULL DEFAULT 'PENDING',
    "premium_cents" INTEGER NOT NULL,
    "installments" INTEGER NOT NULL,
    "policy_number" TEXT,
    "protocol" TEXT,
    "starts_at" DATE,
    "ends_at" DATE,
    "rejection_reason" TEXT,
    "last_error" TEXT,
    "cancel_requested_at" TIMESTAMP(3),
    "cancel_reason" TEXT,
    "cancelled_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "policies_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "policies_result_id_key" ON "policies"("result_id");

-- CreateIndex
CREATE UNIQUE INDEX "policies_policy_number_key" ON "policies"("policy_number");

-- CreateIndex
CREATE INDEX "policies_broker_id_status_idx" ON "policies"("broker_id", "status");

-- CreateIndex
CREATE INDEX "policies_customer_id_idx" ON "policies"("customer_id");

-- CreateIndex
CREATE INDEX "policies_quote_id_idx" ON "policies"("quote_id");

-- CreateIndex
CREATE UNIQUE INDEX "policies_requested_by_id_idempotency_key_key" ON "policies"("requested_by_id", "idempotency_key");

-- AddForeignKey
ALTER TABLE "quotes" ADD CONSTRAINT "quotes_renewal_of_id_fkey" FOREIGN KEY ("renewal_of_id") REFERENCES "policies"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "policies" ADD CONSTRAINT "policies_quote_id_fkey" FOREIGN KEY ("quote_id") REFERENCES "quotes"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "policies" ADD CONSTRAINT "policies_result_id_fkey" FOREIGN KEY ("result_id") REFERENCES "quote_results"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "policies" ADD CONSTRAINT "policies_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "policies" ADD CONSTRAINT "policies_broker_id_fkey" FOREIGN KEY ("broker_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "policies" ADD CONSTRAINT "policies_requested_by_id_fkey" FOREIGN KEY ("requested_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "policies" ADD CONSTRAINT "policies_provider_id_fkey" FOREIGN KEY ("provider_id") REFERENCES "insurance_providers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
