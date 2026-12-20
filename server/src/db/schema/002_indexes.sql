-- VISTEON Inventory Management System — Idempotent T-SQL Indexes & Filtered Unique Constraints
-- Safe for repeated execution on SQL Server 2016+ / Azure SQL / Express.

-- Users: unique sparse account_key & role lookup
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_Users_AccountKey_Unique' AND object_id = OBJECT_ID(N'dbo.Users'))
  CREATE UNIQUE NONCLUSTERED INDEX IX_Users_AccountKey_Unique ON dbo.Users(account_key) WHERE account_key IS NOT NULL;

IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_Users_Role_Active' AND object_id = OBJECT_ID(N'dbo.Users'))
  CREATE NONCLUSTERED INDEX IX_Users_Role_Active ON dbo.Users(role, active);

-- InventoryRecords: partial unique non-empty tracking_id + catalog & lookup indexes
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_InventoryRecords_TrackingId_Unique' AND object_id = OBJECT_ID(N'dbo.InventoryRecords'))
  CREATE UNIQUE NONCLUSTERED INDEX IX_InventoryRecords_TrackingId_Unique ON dbo.InventoryRecords(tracking_id) WHERE tracking_id <> N'';

IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_InventoryRecords_Active_LastInward' AND object_id = OBJECT_ID(N'dbo.InventoryRecords'))
  CREATE NONCLUSTERED INDEX IX_InventoryRecords_Active_LastInward ON dbo.InventoryRecords(active, last_inward_date DESC, id DESC);

IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_InventoryRecords_PartNumber_Mpn' AND object_id = OBJECT_ID(N'dbo.InventoryRecords'))
  CREATE NONCLUSTERED INDEX IX_InventoryRecords_PartNumber_Mpn ON dbo.InventoryRecords(part_number, mpn) INCLUDE (available_quantity, min_stock_threshold, active);

IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_InventoryRecords_Program_Qty' AND object_id = OBJECT_ID(N'dbo.InventoryRecords'))
  CREATE NONCLUSTERED INDEX IX_InventoryRecords_Program_Qty ON dbo.InventoryRecords(program, available_quantity);

IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_InventoryRecords_Rack_Bin' AND object_id = OBJECT_ID(N'dbo.InventoryRecords'))
  CREATE NONCLUSTERED INDEX IX_InventoryRecords_Rack_Bin ON dbo.InventoryRecords(rack, bin);

-- BarcodeRecords
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_BarcodeRecords_InvRec' AND object_id = OBJECT_ID(N'dbo.BarcodeRecords'))
  CREATE NONCLUSTERED INDEX IX_BarcodeRecords_InvRec ON dbo.BarcodeRecords(inventory_record_id);

-- TeamInventories
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_TeamInventories_Team_Qty' AND object_id = OBJECT_ID(N'dbo.TeamInventories'))
  CREATE NONCLUSTERED INDEX IX_TeamInventories_Team_Qty ON dbo.TeamInventories(owning_team, active, available_quantity DESC);

IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_TeamInventories_LocStatus' AND object_id = OBJECT_ID(N'dbo.TeamInventories'))
  CREATE NONCLUSTERED INDEX IX_TeamInventories_LocStatus ON dbo.TeamInventories(owning_team, location_status, rack, pin);

-- ComponentRequests & Items
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_ComponentRequests_Team_Status' AND object_id = OBJECT_ID(N'dbo.ComponentRequests'))
  CREATE NONCLUSTERED INDEX IX_ComponentRequests_Team_Status ON dbo.ComponentRequests(requesting_team, status, requested_at DESC);

IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_ComponentRequests_Status_ReqAt' AND object_id = OBJECT_ID(N'dbo.ComponentRequests'))
  CREATE NONCLUSTERED INDEX IX_ComponentRequests_Status_ReqAt ON dbo.ComponentRequests(status, requested_at DESC);

IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_ComponentRequestItems_Parent' AND object_id = OBJECT_ID(N'dbo.ComponentRequestItems'))
  CREATE NONCLUSTERED INDEX IX_ComponentRequestItems_Parent ON dbo.ComponentRequestItems(component_request_id, sort_order);

IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_ComponentRequestItems_InvRec_Status' AND object_id = OBJECT_ID(N'dbo.ComponentRequestItems'))
  CREATE NONCLUSTERED INDEX IX_ComponentRequestItems_InvRec_Status ON dbo.ComponentRequestItems(inventory_record_id, status);

IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_ComponentRequestItems_PartNumber' AND object_id = OBJECT_ID(N'dbo.ComponentRequestItems'))
  CREATE NONCLUSTERED INDEX IX_ComponentRequestItems_PartNumber ON dbo.ComponentRequestItems(part_number, mpn);

-- StockTransactions
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_StockTransactions_IdempotencyKey_Unique' AND object_id = OBJECT_ID(N'dbo.StockTransactions'))
  CREATE UNIQUE NONCLUSTERED INDEX IX_StockTransactions_IdempotencyKey_Unique ON dbo.StockTransactions(idempotency_key) WHERE idempotency_key IS NOT NULL AND idempotency_key <> N'';

IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_StockTransactions_Type_Date' AND object_id = OBJECT_ID(N'dbo.StockTransactions'))
  CREATE NONCLUSTERED INDEX IX_StockTransactions_Type_Date ON dbo.StockTransactions(type, transaction_date DESC);

IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_StockTransactions_InvRec_Type' AND object_id = OBJECT_ID(N'dbo.StockTransactions'))
  CREATE NONCLUSTERED INDEX IX_StockTransactions_InvRec_Type ON dbo.StockTransactions(inventory_record_id, type, transaction_date DESC);

IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_StockTransactions_Teams_Date' AND object_id = OBJECT_ID(N'dbo.StockTransactions'))
  CREATE NONCLUSTERED INDEX IX_StockTransactions_Teams_Date ON dbo.StockTransactions(source_team, destination_team, transaction_date DESC);

IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_StockTransactions_TransferId' AND object_id = OBJECT_ID(N'dbo.StockTransactions'))
  CREATE NONCLUSTERED INDEX IX_StockTransactions_TransferId ON dbo.StockTransactions(transfer_id, type);

-- Notifications
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_Notifications_DedupeKey_Unique' AND object_id = OBJECT_ID(N'dbo.Notifications'))
  CREATE UNIQUE NONCLUSTERED INDEX IX_Notifications_DedupeKey_Unique ON dbo.Notifications(dedupe_key) WHERE dedupe_key IS NOT NULL AND dedupe_key <> N'';

IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_Notifications_Team_Read_Created' AND object_id = OBJECT_ID(N'dbo.Notifications'))
  CREATE NONCLUSTERED INDEX IX_Notifications_Team_Read_Created ON dbo.Notifications(recipient_team, [read], created_at DESC);

IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_Notifications_ReadAt' AND object_id = OBJECT_ID(N'dbo.Notifications'))
  CREATE NONCLUSTERED INDEX IX_Notifications_ReadAt ON dbo.Notifications([read], read_at) WHERE [read] = 1 AND read_at IS NOT NULL;

-- AuditLogs
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_AuditLogs_CreatedAt' AND object_id = OBJECT_ID(N'dbo.AuditLogs'))
  CREATE NONCLUSTERED INDEX IX_AuditLogs_CreatedAt ON dbo.AuditLogs(category, created_at DESC);
