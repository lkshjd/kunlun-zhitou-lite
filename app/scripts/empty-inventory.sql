-- Only for initial installation without a company inventory. No sample records.
BEGIN;
CREATE TABLE file_inventory(id INTEGER PRIMARY KEY, share_path TEXT, local_path TEXT,
    doc_title TEXT, category TEXT, top_dir TEXT, ext TEXT, size INTEGER, sha256 TEXT,
    page_count INTEGER, parsed_status TEXT);
CREATE TABLE company(id INTEGER PRIMARY KEY, name TEXT, legal_representative TEXT,
    address TEXT, website TEXT, postal_code TEXT, source_file_id INTEGER);
CREATE TABLE staff(id INTEGER PRIMARY KEY, name TEXT, position TEXT,
    company_id INTEGER, source_file_id INTEGER);
CREATE TABLE staff_certificate(id INTEGER PRIMARY KEY, staff_id INTEGER,
    cert_name TEXT, major TEXT, level TEXT, expiry_date TEXT, verified INTEGER, source_file_id INTEGER);
CREATE TABLE project_performance(id INTEGER PRIMARY KEY, project_name TEXT, project_type TEXT,
    category TEXT, start_date TEXT, end_date TEXT, contract_amount REAL, role TEXT,
    company_id INTEGER, source_file_id INTEGER);
CREATE TABLE qualification(id INTEGER PRIMARY KEY, name TEXT, level TEXT, issuer TEXT,
    expiry_date TEXT, verified INTEGER, company_id INTEGER, source_file_id INTEGER);
CREATE TABLE award(id INTEGER PRIMARY KEY, award_name TEXT, award_level TEXT, award_date TEXT,
    issuer TEXT, company_id INTEGER, source_file_id INTEGER);
CREATE TABLE bid_template(id INTEGER PRIMARY KEY, section_title TEXT, section_code TEXT, content_template TEXT);
CREATE TABLE document_text(file_id INTEGER, page_no INTEGER, text TEXT);
CREATE TABLE staff_ocr_queue(file_id INTEGER, ocr_text TEXT);
COMMIT;
