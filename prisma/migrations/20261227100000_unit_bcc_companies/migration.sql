-- BCC copies sent only with one company's invoices: { "e-mail": companyId }.
ALTER TABLE "Unit" ADD COLUMN "bccCompanies" JSONB NOT NULL DEFAULT '{}';
