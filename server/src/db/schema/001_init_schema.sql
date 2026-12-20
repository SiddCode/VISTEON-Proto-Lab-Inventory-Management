-- VISTEON Inventory Management System — Idempotent T-SQL Schema Initialization
-- Safe for repeated execution: never drops tables or overwrites existing records.

-- 1. Roles Lookup Table
IF OBJECT_ID(N'dbo.Roles', N'U') IS NULL
BEGIN
  CREATE TABLE dbo.Roles (
    role_key NVARCHAR(32) NOT NULL CONSTRAINT PK_Roles PRIMARY KEY,
    display_name NVARCHAR(64) NOT NULL,
    created_at DATETIME2(3) NOT NULL CONSTRAINT DF_Roles_CreatedAt DEFAULT (SYSUTCDATETIME())
  );
END;

IF NOT EXISTS (SELECT 1 FROM dbo.Roles WHERE role_key = N'ADMIN')
  INSERT INTO dbo.Roles (role_key, display_name) VALUES (N'ADMIN', N'Administrator');
IF NOT EXISTS (SELECT 1 FROM dbo.Roles WHERE role_key = N'FLA')
  INSERT INTO dbo.Roles (role_key, display_name) VALUES (N'FLA', N'FLA');
IF NOT EXISTS (SELECT 1 FROM dbo.Roles WHERE role_key = N'WIP_PROTO')
  INSERT INTO dbo.Roles (role_key, display_name) VALUES (N'WIP_PROTO', N'WIP PROTO');
IF NOT EXISTS (SELECT 1 FROM dbo.Roles WHERE role_key = N'WIP_VIPRA')
  INSERT INTO dbo.Roles (role_key, display_name) VALUES (N'WIP_VIPRA', N'WIP VIPRA');
IF NOT EXISTS (SELECT 1 FROM dbo.Roles WHERE role_key = N'WIP_WARRANTY')
  INSERT INTO dbo.Roles (role_key, display_name) VALUES (N'WIP_WARRANTY', N'WIP WARRANTY');

-- 2. Teams Lookup Table
IF OBJECT_ID(N'dbo.Teams', N'U') IS NULL
BEGIN
  CREATE TABLE dbo.Teams (
    team_key NVARCHAR(32) NOT NULL CONSTRAINT PK_Teams PRIMARY KEY,
    display_name NVARCHAR(64) NOT NULL,
    is_inventory_team BIT NOT NULL CONSTRAINT DF_Teams_IsInv DEFAULT (0),
    is_wip_team BIT NOT NULL CONSTRAINT DF_Teams_IsWip DEFAULT (0),
    created_at DATETIME2(3) NOT NULL CONSTRAINT DF_Teams_CreatedAt DEFAULT (SYSUTCDATETIME())
  );
END;

IF NOT EXISTS (SELECT 1 FROM dbo.Teams WHERE team_key = N'ADMIN')
  INSERT INTO dbo.Teams (team_key, display_name, is_inventory_team, is_wip_team) VALUES (N'ADMIN', N'ADMIN', 0, 0);
IF NOT EXISTS (SELECT 1 FROM dbo.Teams WHERE team_key = N'FLA')
  INSERT INTO dbo.Teams (team_key, display_name, is_inventory_team, is_wip_team) VALUES (N'FLA', N'FLA', 1, 0);
IF NOT EXISTS (SELECT 1 FROM dbo.Teams WHERE team_key = N'WIP_PROTO')
  INSERT INTO dbo.Teams (team_key, display_name, is_inventory_team, is_wip_team) VALUES (N'WIP_PROTO', N'WIP PROTO', 1, 1);
IF NOT EXISTS (SELECT 1 FROM dbo.Teams WHERE team_key = N'WIP_VIPRA')
  INSERT INTO dbo.Teams (team_key, display_name, is_inventory_team, is_wip_team) VALUES (N'WIP_VIPRA', N'WIP VIPRA', 1, 1);
IF NOT EXISTS (SELECT 1 FROM dbo.Teams WHERE team_key = N'WIP_WARRANTY')
  INSERT INTO dbo.Teams (team_key, display_name, is_inventory_team, is_wip_team) VALUES (N'WIP_WARRANTY', N'WIP WARRANTY', 1, 1);
IF NOT EXISTS (SELECT 1 FROM dbo.Teams WHERE team_key = N'FG_STORE')
  INSERT INTO dbo.Teams (team_key, display_name, is_inventory_team, is_wip_team) VALUES (N'FG_STORE', N'FG Store', 0, 0);

-- 3. Users (Fixed 5 VISTEON Portal Accounts)
IF OBJECT_ID(N'dbo.Users', N'U') IS NULL
BEGIN
  CREATE TABLE dbo.Users (
    id UNIQUEIDENTIFIER NOT NULL CONSTRAINT PK_Users PRIMARY KEY DEFAULT (NEWID()),
    account_key NVARCHAR(32) NULL,
    name NVARCHAR(150) NOT NULL,
    email NVARCHAR(255) NOT NULL,
    password_hash NVARCHAR(255) NOT NULL,
    role NVARCHAR(32) NOT NULL,
    team NVARCHAR(64) NOT NULL,
    team_key NVARCHAR(32) NOT NULL,
    active BIT NOT NULL CONSTRAINT DF_Users_Active DEFAULT (1),
    created_at DATETIME2(3) NOT NULL CONSTRAINT DF_Users_CreatedAt DEFAULT (SYSUTCDATETIME()),
    updated_at DATETIME2(3) NOT NULL CONSTRAINT DF_Users_UpdatedAt DEFAULT (SYSUTCDATETIME()),
    CONSTRAINT UQ_Users_Email UNIQUE (email),
    CONSTRAINT FK_Users_Role FOREIGN KEY (role) REFERENCES dbo.Roles(role_key),
    CONSTRAINT FK_Users_Team FOREIGN KEY (team_key) REFERENCES dbo.Teams(team_key)
  );
END;

-- 4. Suppliers Master Table
IF OBJECT_ID(N'dbo.Suppliers', N'U') IS NULL
BEGIN
  CREATE TABLE dbo.Suppliers (
    id UNIQUEIDENTIFIER NOT NULL CONSTRAINT PK_Suppliers PRIMARY KEY DEFAULT (NEWID()),
    name NVARCHAR(200) NOT NULL,
    normalized_name NVARCHAR(200) NOT NULL,
    location NVARCHAR(255) NOT NULL CONSTRAINT DF_Suppliers_Location DEFAULT (N''),
    created_at DATETIME2(3) NOT NULL CONSTRAINT DF_Suppliers_CreatedAt DEFAULT (SYSUTCDATETIME()),
    updated_at DATETIME2(3) NOT NULL CONSTRAINT DF_Suppliers_UpdatedAt DEFAULT (SYSUTCDATETIME()),
    CONSTRAINT UQ_Suppliers_NormalizedName UNIQUE (normalized_name)
  );
END;

-- 5. Programs Master Table
IF OBJECT_ID(N'dbo.Programs', N'U') IS NULL
BEGIN
  CREATE TABLE dbo.Programs (
    id UNIQUEIDENTIFIER NOT NULL CONSTRAINT PK_Programs PRIMARY KEY DEFAULT (NEWID()),
    name NVARCHAR(120) NOT NULL,
    normalized_name NVARCHAR(120) NOT NULL,
    is_default BIT NOT NULL CONSTRAINT DF_Programs_IsDefault DEFAULT (0),
    is_predefined BIT NOT NULL CONSTRAINT DF_Programs_IsPredefined DEFAULT (0),
    active BIT NOT NULL CONSTRAINT DF_Programs_Active DEFAULT (1),
    created_at DATETIME2(3) NOT NULL CONSTRAINT DF_Programs_CreatedAt DEFAULT (SYSUTCDATETIME()),
    CONSTRAINT UQ_Programs_NormalizedName UNIQUE (normalized_name)
  );
END;

-- 6. Purchase Orders Lookup Table
IF OBJECT_ID(N'dbo.PurchaseOrders', N'U') IS NULL
BEGIN
  CREATE TABLE dbo.PurchaseOrders (
    id UNIQUEIDENTIFIER NOT NULL CONSTRAINT PK_PurchaseOrders PRIMARY KEY DEFAULT (NEWID()),
    po_number NVARCHAR(100) NOT NULL,
    supplier_name NVARCHAR(200) NOT NULL CONSTRAINT DF_PO_SupplierName DEFAULT (N''),
    program NVARCHAR(120) NOT NULL CONSTRAINT DF_PO_Program DEFAULT (N''),
    created_by UNIQUEIDENTIFIER NULL,
    created_at DATETIME2(3) NOT NULL CONSTRAINT DF_PO_CreatedAt DEFAULT (SYSUTCDATETIME()),
    updated_at DATETIME2(3) NOT NULL CONSTRAINT DF_PO_UpdatedAt DEFAULT (SYSUTCDATETIME()),
    CONSTRAINT UQ_PurchaseOrders_PoNumber UNIQUE (po_number),
    CONSTRAINT FK_PurchaseOrders_CreatedBy FOREIGN KEY (created_by) REFERENCES dbo.Users(id)
  );
END;

-- 7. System Settings
IF OBJECT_ID(N'dbo.Settings', N'U') IS NULL
BEGIN
  CREATE TABLE dbo.Settings (
    id UNIQUEIDENTIFIER NOT NULL CONSTRAINT PK_Settings PRIMARY KEY DEFAULT (NEWID()),
    company_name NVARCHAR(120) NOT NULL CONSTRAINT DF_Settings_CompanyName DEFAULT (N'VISTEON'),
    company_logo NVARCHAR(MAX) NOT NULL CONSTRAINT DF_Settings_CompanyLogo DEFAULT (N''),
    allowed_programs_json NVARCHAR(MAX) NOT NULL CONSTRAINT DF_Settings_AllowedPrograms DEFAULT (N'[]'),
    default_box_prefix NVARCHAR(32) NOT NULL CONSTRAINT DF_Settings_BoxPrefix DEFAULT (N'BOX-'),
    low_stock_threshold INT NOT NULL CONSTRAINT DF_Settings_Threshold DEFAULT (10),
    permitted_roles_json NVARCHAR(MAX) NOT NULL CONSTRAINT DF_Settings_Roles DEFAULT (N'[]'),
    fla_fixed_racks_provisioned BIT NOT NULL CONSTRAINT DF_Settings_FlaRacks DEFAULT (0),
    created_at DATETIME2(3) NOT NULL CONSTRAINT DF_Settings_CreatedAt DEFAULT (SYSUTCDATETIME()),
    updated_at DATETIME2(3) NOT NULL CONSTRAINT DF_Settings_UpdatedAt DEFAULT (SYSUTCDATETIME())
  );
END;

-- 8. Team Storage Racks & Pins (Independent Per Team)
IF OBJECT_ID(N'dbo.TeamStorageRacks', N'U') IS NULL
BEGIN
  CREATE TABLE dbo.TeamStorageRacks (
    id UNIQUEIDENTIFIER NOT NULL CONSTRAINT PK_TeamStorageRacks PRIMARY KEY DEFAULT (NEWID()),
    owning_team NVARCHAR(32) NOT NULL,
    name NVARCHAR(120) NOT NULL,
    normalized_name NVARCHAR(120) NOT NULL,
    description NVARCHAR(500) NOT NULL CONSTRAINT DF_Racks_Description DEFAULT (N''),
    active BIT NOT NULL CONSTRAINT DF_Racks_Active DEFAULT (1),
    created_by UNIQUEIDENTIFIER NULL,
    updated_by UNIQUEIDENTIFIER NULL,
    created_at DATETIME2(3) NOT NULL CONSTRAINT DF_Racks_CreatedAt DEFAULT (SYSUTCDATETIME()),
    updated_at DATETIME2(3) NOT NULL CONSTRAINT DF_Racks_UpdatedAt DEFAULT (SYSUTCDATETIME()),
    CONSTRAINT UQ_TeamStorageRacks_TeamName UNIQUE (owning_team, normalized_name),
    CONSTRAINT FK_TeamStorageRacks_Team FOREIGN KEY (owning_team) REFERENCES dbo.Teams(team_key),
    CONSTRAINT FK_TeamStorageRacks_CreatedBy FOREIGN KEY (created_by) REFERENCES dbo.Users(id),
    CONSTRAINT FK_TeamStorageRacks_UpdatedBy FOREIGN KEY (updated_by) REFERENCES dbo.Users(id)
  );
END;

IF OBJECT_ID(N'dbo.TeamStoragePins', N'U') IS NULL
BEGIN
  CREATE TABLE dbo.TeamStoragePins (
    id UNIQUEIDENTIFIER NOT NULL CONSTRAINT PK_TeamStoragePins PRIMARY KEY DEFAULT (NEWID()),
    rack_id UNIQUEIDENTIFIER NOT NULL,
    code NVARCHAR(80) NOT NULL,
    normalized_code NVARCHAR(80) NOT NULL,
    active BIT NOT NULL CONSTRAINT DF_Pins_Active DEFAULT (1),
    created_at DATETIME2(3) NOT NULL CONSTRAINT DF_Pins_CreatedAt DEFAULT (SYSUTCDATETIME()),
    updated_at DATETIME2(3) NOT NULL CONSTRAINT DF_Pins_UpdatedAt DEFAULT (SYSUTCDATETIME()),
    CONSTRAINT UQ_TeamStoragePins_RackCode UNIQUE (rack_id, normalized_code),
    CONSTRAINT FK_TeamStoragePins_Rack FOREIGN KEY (rack_id) REFERENCES dbo.TeamStorageRacks(id) ON DELETE CASCADE
  );
END;

-- 9. FLA Central Inventory Records (Supports Separate Records per Duplicate Part Number)
IF OBJECT_ID(N'dbo.InventoryRecords', N'U') IS NULL
BEGIN
  CREATE TABLE dbo.InventoryRecords (
    id UNIQUEIDENTIFIER NOT NULL CONSTRAINT PK_InventoryRecords PRIMARY KEY DEFAULT (NEWID()),
    part_number NVARCHAR(120) NOT NULL,
    mpn NVARCHAR(120) NOT NULL,
    supplier_id UNIQUEIDENTIFIER NULL,
    supplier_name NVARCHAR(200) NOT NULL CONSTRAINT DF_Inv_SupplierName DEFAULT (N''),
    supplier_details NVARCHAR(300) NOT NULL CONSTRAINT DF_Inv_SupplierDetails DEFAULT (N''),
    supplier_location NVARCHAR(200) NOT NULL CONSTRAINT DF_Inv_SupplierLocation DEFAULT (N''),
    tracking_id NVARCHAR(120) NOT NULL CONSTRAINT DF_Inv_TrackingId DEFAULT (N''),
    barcode NVARCHAR(120) NOT NULL,
    program NVARCHAR(120) NOT NULL CONSTRAINT DF_Inv_Program DEFAULT (N'Not Assigned'),
    destination_team NVARCHAR(32) NOT NULL CONSTRAINT DF_Inv_DestTeam DEFAULT (N''),
    destination_team_label NVARCHAR(64) NOT NULL CONSTRAINT DF_Inv_DestLabel DEFAULT (N''),
    po_number NVARCHAR(100) NOT NULL CONSTRAINT DF_Inv_PoNumber DEFAULT (N''),
    tracking_mode NVARCHAR(32) NOT NULL CONSTRAINT DF_Inv_TrackingMode DEFAULT (N'QUANTITY'),
    available_quantity INT NOT NULL CONSTRAINT DF_Inv_AvailQty DEFAULT (0),
    min_stock_threshold INT NOT NULL CONSTRAINT DF_Inv_MinThresh DEFAULT (10),
    rack NVARCHAR(120) NOT NULL CONSTRAINT DF_Inv_Rack DEFAULT (N'RACK-01'),
    bin NVARCHAR(120) NOT NULL CONSTRAINT DF_Inv_Bin DEFAULT (N'BIN-01'),
    storage_box NVARCHAR(250) NOT NULL CONSTRAINT DF_Inv_StorageBox DEFAULT (N'RACK-01 / BIN-01'),
    remarks NVARCHAR(MAX) NOT NULL CONSTRAINT DF_Inv_Remarks DEFAULT (N''),
    last_inward_date DATETIME2(3) NOT NULL CONSTRAINT DF_Inv_LastInward DEFAULT (SYSUTCDATETIME()),
    active BIT NOT NULL CONSTRAINT DF_Inv_Active DEFAULT (1),
    created_by UNIQUEIDENTIFIER NULL,
    updated_by UNIQUEIDENTIFIER NULL,
    created_at DATETIME2(3) NOT NULL CONSTRAINT DF_Inv_CreatedAt DEFAULT (SYSUTCDATETIME()),
    updated_at DATETIME2(3) NOT NULL CONSTRAINT DF_Inv_UpdatedAt DEFAULT (SYSUTCDATETIME()),
    CONSTRAINT UQ_InventoryRecords_Barcode UNIQUE (barcode),
    CONSTRAINT CHK_InventoryRecords_AvailQty CHECK (available_quantity >= 0),
    CONSTRAINT CHK_InventoryRecords_MinThresh CHECK (min_stock_threshold >= 0),
    CONSTRAINT FK_InventoryRecords_Supplier FOREIGN KEY (supplier_id) REFERENCES dbo.Suppliers(id),
    CONSTRAINT FK_InventoryRecords_CreatedBy FOREIGN KEY (created_by) REFERENCES dbo.Users(id),
    CONSTRAINT FK_InventoryRecords_UpdatedBy FOREIGN KEY (updated_by) REFERENCES dbo.Users(id)
  );
END;

-- 10. Dedicated Barcode Registry
IF OBJECT_ID(N'dbo.BarcodeRecords', N'U') IS NULL
BEGIN
  CREATE TABLE dbo.BarcodeRecords (
    id UNIQUEIDENTIFIER NOT NULL CONSTRAINT PK_BarcodeRecords PRIMARY KEY DEFAULT (NEWID()),
    inventory_record_id UNIQUEIDENTIFIER NOT NULL,
    barcode NVARCHAR(120) NOT NULL,
    format NVARCHAR(32) NOT NULL CONSTRAINT DF_Barcode_Format DEFAULT (N'CODE128'),
    part_number NVARCHAR(120) NOT NULL,
    created_at DATETIME2(3) NOT NULL CONSTRAINT DF_Barcode_CreatedAt DEFAULT (SYSUTCDATETIME()),
    CONSTRAINT UQ_BarcodeRecords_Barcode UNIQUE (barcode),
    CONSTRAINT FK_BarcodeRecords_Inv FOREIGN KEY (inventory_record_id) REFERENCES dbo.InventoryRecords(id) ON DELETE CASCADE
  );
END;

-- 11. Separate Team-Wise Inventory Balances (FLA, WIP_PROTO, WIP_VIPRA, WIP_WARRANTY, FG_STORE)
IF OBJECT_ID(N'dbo.TeamInventories', N'U') IS NULL
BEGIN
  CREATE TABLE dbo.TeamInventories (
    id UNIQUEIDENTIFIER NOT NULL CONSTRAINT PK_TeamInventories PRIMARY KEY DEFAULT (NEWID()),
    inventory_record_id UNIQUEIDENTIFIER NOT NULL,
    owning_team NVARCHAR(32) NOT NULL,
    available_quantity INT NOT NULL CONSTRAINT DF_TeamInv_AvailQty DEFAULT (0),
    received_quantity INT NOT NULL CONSTRAINT DF_TeamInv_RecvQty DEFAULT (0),
    last_request_id NVARCHAR(100) NOT NULL CONSTRAINT DF_TeamInv_LastReq DEFAULT (N''),
    last_transfer_id NVARCHAR(100) NOT NULL CONSTRAINT DF_TeamInv_LastTrf DEFAULT (N''),
    assigned_location NVARCHAR(250) NOT NULL CONSTRAINT DF_TeamInv_AssignedLoc DEFAULT (N'Location Pending'),
    rack NVARCHAR(120) NOT NULL CONSTRAINT DF_TeamInv_Rack DEFAULT (N'Location Pending'),
    pin NVARCHAR(120) NOT NULL CONSTRAINT DF_TeamInv_Pin DEFAULT (N'Location Pending'),
    bin NVARCHAR(120) NOT NULL CONSTRAINT DF_TeamInv_Bin DEFAULT (N'Location Pending'),
    location_status NVARCHAR(32) NOT NULL CONSTRAINT DF_TeamInv_LocStatus DEFAULT (N'LOCATION_PENDING'),
    location_assigned_at DATETIME2(3) NULL,
    location_assigned_by UNIQUEIDENTIFIER NULL,
    location_assigned_by_name NVARCHAR(150) NOT NULL CONSTRAINT DF_TeamInv_LocByName DEFAULT (N''),
    received_date DATETIME2(3) NOT NULL CONSTRAINT DF_TeamInv_RecvDate DEFAULT (SYSUTCDATETIME()),
    last_transferred_by UNIQUEIDENTIFIER NULL,
    active BIT NOT NULL CONSTRAINT DF_TeamInv_Active DEFAULT (1),
    created_at DATETIME2(3) NOT NULL CONSTRAINT DF_TeamInv_CreatedAt DEFAULT (SYSUTCDATETIME()),
    updated_at DATETIME2(3) NOT NULL CONSTRAINT DF_TeamInv_UpdatedAt DEFAULT (SYSUTCDATETIME()),
    CONSTRAINT UQ_TeamInventories_RecTeam UNIQUE (inventory_record_id, owning_team),
    CONSTRAINT CHK_TeamInventories_AvailQty CHECK (available_quantity >= 0),
    CONSTRAINT CHK_TeamInventories_RecvQty CHECK (received_quantity >= 0),
    CONSTRAINT CHK_TeamInventories_LocStatus CHECK (location_status IN (N'LOCATION_PENDING', N'ASSIGNED')),
    CONSTRAINT FK_TeamInventories_Inv FOREIGN KEY (inventory_record_id) REFERENCES dbo.InventoryRecords(id),
    CONSTRAINT FK_TeamInventories_Team FOREIGN KEY (owning_team) REFERENCES dbo.Teams(team_key),
    CONSTRAINT FK_TeamInventories_LocBy FOREIGN KEY (location_assigned_by) REFERENCES dbo.Users(id),
    CONSTRAINT FK_TeamInventories_TrfBy FOREIGN KEY (last_transferred_by) REFERENCES dbo.Users(id)
  );
END;

IF OBJECT_ID(N'dbo.TeamInventoryLocationHistory', N'U') IS NULL
BEGIN
  CREATE TABLE dbo.TeamInventoryLocationHistory (
    id UNIQUEIDENTIFIER NOT NULL CONSTRAINT PK_TeamInvLocHist PRIMARY KEY DEFAULT (NEWID()),
    team_inventory_id UNIQUEIDENTIFIER NOT NULL,
    action NVARCHAR(32) NOT NULL,
    from_rack NVARCHAR(120) NOT NULL CONSTRAINT DF_LocHist_FromRack DEFAULT (N''),
    from_pin NVARCHAR(120) NOT NULL CONSTRAINT DF_LocHist_FromPin DEFAULT (N''),
    to_rack NVARCHAR(120) NOT NULL CONSTRAINT DF_LocHist_ToRack DEFAULT (N''),
    to_pin NVARCHAR(120) NOT NULL CONSTRAINT DF_LocHist_ToPin DEFAULT (N''),
    remarks NVARCHAR(MAX) NOT NULL CONSTRAINT DF_LocHist_Remarks DEFAULT (N''),
    changed_by UNIQUEIDENTIFIER NULL,
    changed_by_name NVARCHAR(150) NOT NULL CONSTRAINT DF_LocHist_ChangedByName DEFAULT (N'System'),
    changed_at DATETIME2(3) NOT NULL CONSTRAINT DF_LocHist_ChangedAt DEFAULT (SYSUTCDATETIME()),
    CONSTRAINT FK_TeamInvLocHist_Bal FOREIGN KEY (team_inventory_id) REFERENCES dbo.TeamInventories(id) ON DELETE CASCADE,
    CONSTRAINT FK_TeamInvLocHist_User FOREIGN KEY (changed_by) REFERENCES dbo.Users(id)
  );
END;

-- 12. Component Requests & Line Items
IF OBJECT_ID(N'dbo.ComponentRequests', N'U') IS NULL
BEGIN
  CREATE TABLE dbo.ComponentRequests (
    id UNIQUEIDENTIFIER NOT NULL CONSTRAINT PK_ComponentRequests PRIMARY KEY DEFAULT (NEWID()),
    request_id NVARCHAR(100) NOT NULL,
    is_bulk BIT NOT NULL CONSTRAINT DF_CompReq_IsBulk DEFAULT (0),
    request_source NVARCHAR(32) NOT NULL CONSTRAINT DF_CompReq_Source DEFAULT (N'MANUAL'),
    uploaded_filename NVARCHAR(255) NOT NULL CONSTRAINT DF_CompReq_Filename DEFAULT (N''),
    item_count INT NOT NULL CONSTRAINT DF_CompReq_ItemCount DEFAULT (1),
    inventory_record_id UNIQUEIDENTIFIER NULL,
    part_number NVARCHAR(255) NOT NULL CONSTRAINT DF_CompReq_Part DEFAULT (N''),
    mpn NVARCHAR(120) NOT NULL CONSTRAINT DF_CompReq_Mpn DEFAULT (N''),
    tracking_id NVARCHAR(120) NOT NULL CONSTRAINT DF_CompReq_Trk DEFAULT (N''),
    barcode NVARCHAR(120) NOT NULL CONSTRAINT DF_CompReq_Bc DEFAULT (N''),
    program NVARCHAR(255) NOT NULL CONSTRAINT DF_CompReq_Prog DEFAULT (N''),
    rack NVARCHAR(120) NOT NULL CONSTRAINT DF_CompReq_Rack DEFAULT (N''),
    bin NVARCHAR(120) NOT NULL CONSTRAINT DF_CompReq_Bin DEFAULT (N''),
    storage_box NVARCHAR(250) NOT NULL CONSTRAINT DF_CompReq_Box DEFAULT (N''),
    requesting_team NVARCHAR(64) NOT NULL,
    requested_quantity INT NOT NULL,
    accepted_quantity INT NOT NULL CONSTRAINT DF_CompReq_AccQty DEFAULT (0),
    issued_quantity INT NOT NULL CONSTRAINT DF_CompReq_IssQty DEFAULT (0),
    required_date DATE NOT NULL,
    purpose NVARCHAR(MAX) NOT NULL CONSTRAINT DF_CompReq_Purpose DEFAULT (N''),
    status NVARCHAR(32) NOT NULL CONSTRAINT DF_CompReq_Status DEFAULT (N'PENDING'),
    rejection_reason NVARCHAR(MAX) NOT NULL CONSTRAINT DF_CompReq_Rej DEFAULT (N''),
    fla_remarks NVARCHAR(MAX) NOT NULL CONSTRAINT DF_CompReq_FlaRem DEFAULT (N''),
    requested_by UNIQUEIDENTIFIER NOT NULL,
    requested_by_name NVARCHAR(150) NOT NULL CONSTRAINT DF_CompReq_ReqByName DEFAULT (N'WIP Team'),
    reviewed_by UNIQUEIDENTIFIER NULL,
    reviewed_by_name NVARCHAR(150) NOT NULL CONSTRAINT DF_CompReq_RevByName DEFAULT (N''),
    issued_by UNIQUEIDENTIFIER NULL,
    issued_by_name NVARCHAR(150) NOT NULL CONSTRAINT DF_CompReq_IssByName DEFAULT (N''),
    requested_at DATETIME2(3) NOT NULL CONSTRAINT DF_CompReq_ReqAt DEFAULT (SYSUTCDATETIME()),
    reviewed_at DATETIME2(3) NULL,
    issued_at DATETIME2(3) NULL,
    cancelled_at DATETIME2(3) NULL,
    cancellation_reason NVARCHAR(MAX) NOT NULL CONSTRAINT DF_CompReq_CancelReason DEFAULT (N''),
    cancelled_by UNIQUEIDENTIFIER NULL,
    cancelled_by_name NVARCHAR(150) NOT NULL CONSTRAINT DF_CompReq_CancelByName DEFAULT (N''),
    cancelled_by_team NVARCHAR(64) NOT NULL CONSTRAINT DF_CompReq_CancelByTeam DEFAULT (N''),
    created_at DATETIME2(3) NOT NULL CONSTRAINT DF_CompReq_CreatedAt DEFAULT (SYSUTCDATETIME()),
    updated_at DATETIME2(3) NOT NULL CONSTRAINT DF_CompReq_UpdatedAt DEFAULT (SYSUTCDATETIME()),
    CONSTRAINT UQ_ComponentRequests_RequestId UNIQUE (request_id),
    CONSTRAINT FK_ComponentRequests_Inv FOREIGN KEY (inventory_record_id) REFERENCES dbo.InventoryRecords(id),
    CONSTRAINT FK_ComponentRequests_ReqBy FOREIGN KEY (requested_by) REFERENCES dbo.Users(id),
    CONSTRAINT FK_ComponentRequests_RevBy FOREIGN KEY (reviewed_by) REFERENCES dbo.Users(id),
    CONSTRAINT FK_ComponentRequests_IssBy FOREIGN KEY (issued_by) REFERENCES dbo.Users(id),
    CONSTRAINT FK_ComponentRequests_CanBy FOREIGN KEY (cancelled_by) REFERENCES dbo.Users(id)
  );
END;

IF OBJECT_ID(N'dbo.ComponentRequestItems', N'U') IS NULL
BEGIN
  CREATE TABLE dbo.ComponentRequestItems (
    id UNIQUEIDENTIFIER NOT NULL CONSTRAINT PK_ComponentRequestItems PRIMARY KEY DEFAULT (NEWID()),
    component_request_id UNIQUEIDENTIFIER NOT NULL,
    sort_order INT NOT NULL CONSTRAINT DF_ReqItems_Sort DEFAULT (0),
    inventory_record_id UNIQUEIDENTIFIER NOT NULL,
    part_number NVARCHAR(120) NOT NULL,
    mpn NVARCHAR(120) NOT NULL,
    tracking_id NVARCHAR(120) NOT NULL CONSTRAINT DF_ReqItems_Trk DEFAULT (N''),
    barcode NVARCHAR(120) NOT NULL CONSTRAINT DF_ReqItems_Bc DEFAULT (N''),
    program NVARCHAR(120) NOT NULL,
    rack NVARCHAR(120) NOT NULL CONSTRAINT DF_ReqItems_Rack DEFAULT (N''),
    bin NVARCHAR(120) NOT NULL CONSTRAINT DF_ReqItems_Bin DEFAULT (N''),
    storage_box NVARCHAR(250) NOT NULL CONSTRAINT DF_ReqItems_Box DEFAULT (N''),
    requested_quantity INT NOT NULL,
    accepted_quantity INT NOT NULL CONSTRAINT DF_ReqItems_AccQty DEFAULT (0),
    issued_quantity INT NOT NULL CONSTRAINT DF_ReqItems_IssQty DEFAULT (0),
    fla_available_at_request INT NULL,
    min_threshold_at_request INT NULL,
    remaining_after_request INT NULL,
    threshold_warning BIT NOT NULL CONSTRAINT DF_ReqItems_ThreshWarn DEFAULT (0),
    threshold_warning_message NVARCHAR(MAX) NOT NULL CONSTRAINT DF_ReqItems_ThreshMsg DEFAULT (N''),
    purpose NVARCHAR(MAX) NOT NULL CONSTRAINT DF_ReqItems_Purpose DEFAULT (N''),
    status NVARCHAR(32) NOT NULL CONSTRAINT DF_ReqItems_Status DEFAULT (N'PENDING'),
    rejection_reason NVARCHAR(MAX) NOT NULL CONSTRAINT DF_ReqItems_Rej DEFAULT (N''),
    fla_remarks NVARCHAR(MAX) NOT NULL CONSTRAINT DF_ReqItems_FlaRem DEFAULT (N''),
    reviewed_by UNIQUEIDENTIFIER NULL,
    reviewed_by_name NVARCHAR(150) NOT NULL CONSTRAINT DF_ReqItems_RevByName DEFAULT (N''),
    reviewed_at DATETIME2(3) NULL,
    issued_by UNIQUEIDENTIFIER NULL,
    issued_by_name NVARCHAR(150) NOT NULL CONSTRAINT DF_ReqItems_IssByName DEFAULT (N''),
    issued_at DATETIME2(3) NULL,
    CONSTRAINT FK_ReqItems_Parent FOREIGN KEY (component_request_id) REFERENCES dbo.ComponentRequests(id) ON DELETE CASCADE,
    CONSTRAINT FK_ReqItems_Inv FOREIGN KEY (inventory_record_id) REFERENCES dbo.InventoryRecords(id),
    CONSTRAINT FK_ReqItems_RevBy FOREIGN KEY (reviewed_by) REFERENCES dbo.Users(id),
    CONSTRAINT FK_ReqItems_IssBy FOREIGN KEY (issued_by) REFERENCES dbo.Users(id)
  );
END;

-- 13. Immutable Stock Transactions Audit Ledger
IF OBJECT_ID(N'dbo.StockTransactions', N'U') IS NULL
BEGIN
  CREATE TABLE dbo.StockTransactions (
    id UNIQUEIDENTIFIER NOT NULL CONSTRAINT PK_StockTransactions PRIMARY KEY DEFAULT (NEWID()),
    transaction_id NVARCHAR(100) NOT NULL,
    type NVARCHAR(32) NOT NULL,
    inventory_record_id UNIQUEIDENTIFIER NOT NULL,
    part_number NVARCHAR(120) NOT NULL,
    mpn NVARCHAR(120) NOT NULL,
    tracking_id NVARCHAR(120) NOT NULL CONSTRAINT DF_Txn_Trk DEFAULT (N''),
    barcode NVARCHAR(120) NOT NULL CONSTRAINT DF_Txn_Bc DEFAULT (N''),
    program NVARCHAR(120) NOT NULL,
    rack NVARCHAR(120) NOT NULL CONSTRAINT DF_Txn_Rack DEFAULT (N'RACK-01'),
    bin NVARCHAR(120) NOT NULL CONSTRAINT DF_Txn_Bin DEFAULT (N'BIN-01'),
    storage_box NVARCHAR(250) NOT NULL,
    quantity INT NOT NULL CONSTRAINT CHK_Txn_Qty CHECK (quantity >= 1),
    previous_quantity INT NULL,
    new_quantity INT NULL,
    transaction_date DATETIME2(3) NOT NULL CONSTRAINT DF_Txn_Date DEFAULT (SYSUTCDATETIME()),
    recipient NVARCHAR(200) NOT NULL CONSTRAINT DF_Txn_Recip DEFAULT (N''),
    reference_number NVARCHAR(150) NOT NULL CONSTRAINT DF_Txn_Ref DEFAULT (N''),
    remarks NVARCHAR(MAX) NOT NULL CONSTRAINT DF_Txn_Rem DEFAULT (N''),
    processed_by UNIQUEIDENTIFIER NULL,
    processed_by_name NVARCHAR(150) NOT NULL CONSTRAINT DF_Txn_ProcName DEFAULT (N'System'),
    request_id NVARCHAR(100) NOT NULL CONSTRAINT DF_Txn_ReqId DEFAULT (N''),
    component_request_id UNIQUEIDENTIFIER NULL,
    requesting_team NVARCHAR(64) NOT NULL CONSTRAINT DF_Txn_ReqTeam DEFAULT (N''),
    transfer_id NVARCHAR(100) NOT NULL CONSTRAINT DF_Txn_TrfId DEFAULT (N''),
    source_team NVARCHAR(32) NOT NULL CONSTRAINT DF_Txn_SrcTeam DEFAULT (N''),
    destination_team NVARCHAR(32) NOT NULL CONSTRAINT DF_Txn_DstTeam DEFAULT (N''),
    linked_transaction_id NVARCHAR(100) NOT NULL CONSTRAINT DF_Txn_LinkedId DEFAULT (N''),
    previous_team_stock INT NULL,
    total_stock_after_issue INT NULL,
    purpose NVARCHAR(MAX) NOT NULL CONSTRAINT DF_Txn_Purpose DEFAULT (N''),
    destination_balance_id UNIQUEIDENTIFIER NULL,
    destination_rack NVARCHAR(120) NOT NULL CONSTRAINT DF_Txn_DstRack DEFAULT (N'Location Pending'),
    destination_pin NVARCHAR(120) NOT NULL CONSTRAINT DF_Txn_DstPin DEFAULT (N'Location Pending'),
    destination_location_status NVARCHAR(32) NOT NULL CONSTRAINT DF_Txn_DstLocStatus DEFAULT (N'LOCATION_PENDING'),
    po_number NVARCHAR(100) NOT NULL CONSTRAINT DF_Txn_Po DEFAULT (N''),
    supplier_name NVARCHAR(200) NOT NULL CONSTRAINT DF_Txn_SupName DEFAULT (N''),
    supplier_details NVARCHAR(300) NOT NULL CONSTRAINT DF_Txn_SupDet DEFAULT (N''),
    supplier_location NVARCHAR(200) NOT NULL CONSTRAINT DF_Txn_SupLoc DEFAULT (N''),
    idempotency_key NVARCHAR(150) NULL,
    created_at DATETIME2(3) NOT NULL CONSTRAINT DF_Txn_CreatedAt DEFAULT (SYSUTCDATETIME()),
    updated_at DATETIME2(3) NOT NULL CONSTRAINT DF_Txn_UpdatedAt DEFAULT (SYSUTCDATETIME()),
    CONSTRAINT UQ_StockTransactions_TxnId UNIQUE (transaction_id),
    CONSTRAINT FK_StockTransactions_Inv FOREIGN KEY (inventory_record_id) REFERENCES dbo.InventoryRecords(id),
    CONSTRAINT FK_StockTransactions_User FOREIGN KEY (processed_by) REFERENCES dbo.Users(id),
    CONSTRAINT FK_StockTransactions_Req FOREIGN KEY (component_request_id) REFERENCES dbo.ComponentRequests(id),
    CONSTRAINT FK_StockTransactions_DestBal FOREIGN KEY (destination_balance_id) REFERENCES dbo.TeamInventories(id)
  );
END;

-- 14. Request Issue History Entries
IF OBJECT_ID(N'dbo.ComponentRequestIssueHistory', N'U') IS NULL
BEGIN
  CREATE TABLE dbo.ComponentRequestIssueHistory (
    id UNIQUEIDENTIFIER NOT NULL CONSTRAINT PK_CompReqIssueHist PRIMARY KEY DEFAULT (NEWID()),
    component_request_id UNIQUEIDENTIFIER NOT NULL,
    component_request_item_id UNIQUEIDENTIFIER NULL,
    stock_transaction_id UNIQUEIDENTIFIER NOT NULL,
    transaction_id NVARCHAR(100) NOT NULL,
    quantity INT NOT NULL,
    remarks NVARCHAR(MAX) NOT NULL CONSTRAINT DF_ReqIssHist_Rem DEFAULT (N''),
    issued_by UNIQUEIDENTIFIER NOT NULL,
    issued_by_name NVARCHAR(150) NOT NULL CONSTRAINT DF_ReqIssHist_ByName DEFAULT (N'FLA Team'),
    issued_at DATETIME2(3) NOT NULL CONSTRAINT DF_ReqIssHist_At DEFAULT (SYSUTCDATETIME()),
    CONSTRAINT FK_ReqIssHist_Req FOREIGN KEY (component_request_id) REFERENCES dbo.ComponentRequests(id) ON DELETE CASCADE,
    CONSTRAINT FK_ReqIssHist_Item FOREIGN KEY (component_request_item_id) REFERENCES dbo.ComponentRequestItems(id),
    CONSTRAINT FK_ReqIssHist_Txn FOREIGN KEY (stock_transaction_id) REFERENCES dbo.StockTransactions(id),
    CONSTRAINT FK_ReqIssHist_User FOREIGN KEY (issued_by) REFERENCES dbo.Users(id)
  );
END;

-- 15. Team Notifications
IF OBJECT_ID(N'dbo.Notifications', N'U') IS NULL
BEGIN
  CREATE TABLE dbo.Notifications (
    id UNIQUEIDENTIFIER NOT NULL CONSTRAINT PK_Notifications PRIMARY KEY DEFAULT (NEWID()),
    recipient_team NVARCHAR(32) NOT NULL,
    recipient_team_label NVARCHAR(64) NOT NULL,
    recipient_user_id UNIQUEIDENTIFIER NULL,
    type NVARCHAR(64) NOT NULL CONSTRAINT DF_Notif_Type DEFAULT (N'FLA_ITEM_ASSIGNED'),
    title NVARCHAR(255) NOT NULL,
    message NVARCHAR(MAX) NOT NULL,
    inventory_record_id UNIQUEIDENTIFIER NULL,
    item_name NVARCHAR(255) NOT NULL CONSTRAINT DF_Notif_ItemName DEFAULT (N''),
    part_number NVARCHAR(120) NOT NULL CONSTRAINT DF_Notif_Part DEFAULT (N''),
    mpn NVARCHAR(120) NOT NULL CONSTRAINT DF_Notif_Mpn DEFAULT (N''),
    tracking_id NVARCHAR(120) NOT NULL CONSTRAINT DF_Notif_Trk DEFAULT (N''),
    barcode NVARCHAR(120) NOT NULL CONSTRAINT DF_Notif_Bc DEFAULT (N''),
    program NVARCHAR(120) NOT NULL CONSTRAINT DF_Notif_Prog DEFAULT (N''),
    po_number NVARCHAR(100) NOT NULL CONSTRAINT DF_Notif_Po DEFAULT (N''),
    quantity INT NOT NULL CONSTRAINT DF_Notif_Qty DEFAULT (0),
    created_by UNIQUEIDENTIFIER NULL,
    created_by_name NVARCHAR(150) NOT NULL CONSTRAINT DF_Notif_CrtByName DEFAULT (N'FLA'),
    created_by_team NVARCHAR(32) NOT NULL CONSTRAINT DF_Notif_CrtTeam DEFAULT (N'FLA'),
    created_by_team_label NVARCHAR(64) NOT NULL CONSTRAINT DF_Notif_CrtTeamLabel DEFAULT (N'FLA Central Inventory'),
    destination_team NVARCHAR(32) NOT NULL CONSTRAINT DF_Notif_DstTeam DEFAULT (N''),
    destination_team_label NVARCHAR(64) NOT NULL CONSTRAINT DF_Notif_DstTeamLabel DEFAULT (N''),
    supplier_name NVARCHAR(200) NOT NULL CONSTRAINT DF_Notif_SupName DEFAULT (N''),
    supplier_location NVARCHAR(200) NOT NULL CONSTRAINT DF_Notif_SupLoc DEFAULT (N''),
    storage_box NVARCHAR(250) NOT NULL CONSTRAINT DF_Notif_Box DEFAULT (N''),
    remarks NVARCHAR(MAX) NOT NULL CONSTRAINT DF_Notif_Rem DEFAULT (N''),
    transfer_id NVARCHAR(100) NOT NULL CONSTRAINT DF_Notif_TrfId DEFAULT (N''),
    request_id NVARCHAR(100) NOT NULL CONSTRAINT DF_Notif_ReqId DEFAULT (N''),
    cancellation_reason NVARCHAR(MAX) NOT NULL CONSTRAINT DF_Notif_CanReason DEFAULT (N''),
    transaction_id NVARCHAR(100) NOT NULL CONSTRAINT DF_Notif_TxnId DEFAULT (N''),
    transaction_date DATETIME2(3) NULL,
    [read] BIT NOT NULL CONSTRAINT DF_Notif_Read DEFAULT (0),
    read_at DATETIME2(3) NULL,
    read_by UNIQUEIDENTIFIER NULL,
    dedupe_key NVARCHAR(200) NULL,
    created_at DATETIME2(3) NOT NULL CONSTRAINT DF_Notif_CreatedAt DEFAULT (SYSUTCDATETIME()),
    updated_at DATETIME2(3) NOT NULL CONSTRAINT DF_Notif_UpdatedAt DEFAULT (SYSUTCDATETIME()),
    CONSTRAINT FK_Notif_RecipUser FOREIGN KEY (recipient_user_id) REFERENCES dbo.Users(id),
    CONSTRAINT FK_Notif_Inv FOREIGN KEY (inventory_record_id) REFERENCES dbo.InventoryRecords(id),
    CONSTRAINT FK_Notif_CreatedBy FOREIGN KEY (created_by) REFERENCES dbo.Users(id),
    CONSTRAINT FK_Notif_ReadBy FOREIGN KEY (read_by) REFERENCES dbo.Users(id)
  );
END;

-- 16. Structured Security & Inventory Audit Logs
IF OBJECT_ID(N'dbo.AuditLogs', N'U') IS NULL
BEGIN
  CREATE TABLE dbo.AuditLogs (
    id UNIQUEIDENTIFIER NOT NULL CONSTRAINT PK_AuditLogs PRIMARY KEY DEFAULT (NEWID()),
    category NVARCHAR(64) NOT NULL,
    operation NVARCHAR(64) NOT NULL,
    actor_id UNIQUEIDENTIFIER NULL,
    actor_role NVARCHAR(32) NOT NULL CONSTRAINT DF_Audit_ActorRole DEFAULT (N''),
    actor_name NVARCHAR(150) NOT NULL CONSTRAINT DF_Audit_ActorName DEFAULT (N''),
    entity_type NVARCHAR(64) NOT NULL CONSTRAINT DF_Audit_EntityType DEFAULT (N''),
    entity_id NVARCHAR(120) NOT NULL CONSTRAINT DF_Audit_EntityId DEFAULT (N''),
    part_number NVARCHAR(120) NOT NULL CONSTRAINT DF_Audit_Part DEFAULT (N''),
    quantity_change INT NULL,
    source_team NVARCHAR(32) NOT NULL CONSTRAINT DF_Audit_SrcTeam DEFAULT (N''),
    destination_team NVARCHAR(32) NOT NULL CONSTRAINT DF_Audit_DstTeam DEFAULT (N''),
    details_json NVARCHAR(MAX) NOT NULL CONSTRAINT DF_Audit_Details DEFAULT (N'{}'),
    request_id NVARCHAR(100) NOT NULL CONSTRAINT DF_Audit_ReqId DEFAULT (N''),
    created_at DATETIME2(3) NOT NULL CONSTRAINT DF_Audit_CreatedAt DEFAULT (SYSUTCDATETIME())
  );
END;
