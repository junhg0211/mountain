import { TURN_TIMEOUT_SECONDS } from './betting/turn-policy';
import { SQL } from 'bun';
import dotenv from 'dotenv';
import { CBP_TABLES, DEALER_TABLES } from './db/cbp-schema';

dotenv.config();

let dbPromise: Promise<SQL> | null = null;

const LOTTERY_TABLES = [
	`CREATE TABLE IF NOT EXISTS lottery_funds (
		guild_id VARCHAR(255) PRIMARY KEY,
		holder_id VARCHAR(255) NOT NULL,
		balance DECIMAL(15,2) NOT NULL DEFAULT 0.00,
		updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
		FOREIGN KEY (holder_id) REFERENCES users(id) ON DELETE RESTRICT,
		CHECK (balance >= 0.00)
	)`,
	`CREATE TABLE IF NOT EXISTS lottery_rounds (
		guild_id VARCHAR(255) NOT NULL,
		round_number INT NOT NULL,
		opens_at BIGINT NOT NULL,
		closes_at BIGINT NOT NULL,
		drawn_at TIMESTAMP NULL,
		settled_at TIMESTAMP NULL,
		status VARCHAR(16) NOT NULL DEFAULT 'open',
		carry_in DECIMAL(15,2) NOT NULL DEFAULT 0.00,
		sales DECIMAL(15,2) NOT NULL DEFAULT 0.00,
		fund_before DECIMAL(15,2),
		winning_numbers JSON,
		total_weight INT NOT NULL DEFAULT 0,
		paid DECIMAL(15,2) NOT NULL DEFAULT 0.00,
		burned DECIMAL(15,2) NOT NULL DEFAULT 0.00,
		carry_out DECIMAL(15,2),
		PRIMARY KEY (guild_id, round_number),
		INDEX lottery_rounds_due (status, closes_at)
	)`,
	`CREATE TABLE IF NOT EXISTS lottery_tickets (
		id CHAR(36) PRIMARY KEY,
		guild_id VARCHAR(255) NOT NULL,
		round_number INT NOT NULL,
		user_id VARCHAR(255) NOT NULL,
		number SMALLINT NOT NULL,
		purchased_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
		rank_number TINYINT,
		weight TINYINT NOT NULL DEFAULT 0,
		payout DECIMAL(15,2) NOT NULL DEFAULT 0.00,
		INDEX lottery_tickets_owner (guild_id, round_number, user_id),
		FOREIGN KEY (guild_id, round_number) REFERENCES lottery_rounds(guild_id, round_number),
		FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE RESTRICT,
		CHECK (number BETWEEN 0 AND 399)
	)`,
	`CREATE TABLE IF NOT EXISTS lottery_fund_movements (
		id BIGINT AUTO_INCREMENT PRIMARY KEY,
		guild_id VARCHAR(255) NOT NULL,
		round_number INT NOT NULL,
		transaction_id BIGINT NOT NULL,
		movement_type VARCHAR(16) NOT NULL,
		amount DECIMAL(15,2) NOT NULL,
		balance_before DECIMAL(15,2) NOT NULL,
		balance_after DECIMAL(15,2) NOT NULL,
		created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
		UNIQUE KEY lottery_movement_transaction (transaction_id),
		FOREIGN KEY (guild_id, round_number) REFERENCES lottery_rounds(guild_id, round_number),
		FOREIGN KEY (transaction_id) REFERENCES transactions(id),
		CHECK (amount >= 0.01), CHECK (balance_after >= 0.00)
	)`,
	`CREATE TABLE IF NOT EXISTS lottery_payouts (
		guild_id VARCHAR(255) NOT NULL,
		round_number INT NOT NULL,
		user_id VARCHAR(255) NOT NULL,
		ticket_ids JSON NOT NULL,
		weight INT NOT NULL,
		amount DECIMAL(15,2) NOT NULL,
		transaction_id BIGINT,
		paid_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
		PRIMARY KEY (guild_id, round_number, user_id),
		FOREIGN KEY (guild_id, round_number) REFERENCES lottery_rounds(guild_id, round_number),
		FOREIGN KEY (transaction_id) REFERENCES transactions(id)
	)`,
	`CREATE TABLE IF NOT EXISTS lottery_announcements (
		guild_id VARCHAR(255) NOT NULL,
		round_number INT NOT NULL,
		chunk_index INT NOT NULL,
		content TEXT NOT NULL,
		nonce VARCHAR(25) NOT NULL,
		reserved_at BIGINT,
		sent_at TIMESTAMP NULL,
		PRIMARY KEY (guild_id, round_number, chunk_index),
		FOREIGN KEY (guild_id, round_number) REFERENCES lottery_rounds(guild_id, round_number)
	)`
] as const;

const LOTTERY_ACCOUNT_GUARD = `CREATE TRIGGER accounts_lottery_fund_guard BEFORE UPDATE ON accounts FOR EACH ROW
BEGIN
		DECLARE reserved DECIMAL(15,2) DEFAULT 0.00;
		SELECT COALESCE(MAX(balance), 0.00) INTO reserved FROM lottery_funds
		WHERE guild_id=OLD.guild_id AND holder_id=OLD.user_id LOCK IN SHARE MODE;
		IF NEW.balance < reserved THEN
			SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='Lottery fund is reserved; insufficient general funds';
		END IF;
END`;

const TABLES = [
	`CREATE TABLE IF NOT EXISTS users (
		id VARCHAR(255) PRIMARY KEY,
		username VARCHAR(255) NOT NULL,
		avatar_url VARCHAR(255),
		created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
	)`,
	`CREATE TABLE IF NOT EXISTS accounts (
		id INT AUTO_INCREMENT PRIMARY KEY,
		guild_id VARCHAR(255) NOT NULL,
		user_id VARCHAR(255) NOT NULL,
		balance DECIMAL(15, 2) DEFAULT 0.00,
		created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
		UNIQUE KEY accounts_guild_user_unique (guild_id, user_id),
		INDEX accounts_user_id_fk (user_id),
		FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
	)`,
	`CREATE TABLE IF NOT EXISTS sessions (
		id VARCHAR(36) PRIMARY KEY,
		user_id VARCHAR(255) NOT NULL,
		expires_at TIMESTAMP NOT NULL,
		created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
		INDEX sessions_expires_at_idx (expires_at),
		FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
	)`,
	`CREATE TABLE IF NOT EXISTS user_guilds (
		user_id VARCHAR(255) NOT NULL,
		guild_id VARCHAR(255) NOT NULL,
		guild_name VARCHAR(255) NOT NULL,
		icon_hash VARCHAR(255),
		permissions VARCHAR(32) NOT NULL,
		updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
		PRIMARY KEY (user_id, guild_id),
		INDEX user_guilds_guild_idx (guild_id),
		FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
	)`,
	`CREATE TABLE IF NOT EXISTS items (
		id BIGINT AUTO_INCREMENT PRIMARY KEY,
		guild_id VARCHAR(255) NOT NULL,
		item_key VARCHAR(64) NOT NULL,
		name VARCHAR(80) NOT NULL,
		description VARCHAR(500) NOT NULL DEFAULT '',
		item_type VARCHAR(32) NOT NULL,
		rarity VARCHAR(16) NOT NULL DEFAULT 'common',
		icon_emoji VARCHAR(32) NOT NULL,
		stackable BOOLEAN NOT NULL DEFAULT TRUE,
		max_stack INT,
		tradable BOOLEAN NOT NULL DEFAULT FALSE,
		usable BOOLEAN NOT NULL DEFAULT FALSE,
		consumed_on_use BOOLEAN NOT NULL DEFAULT TRUE,
		purchase_price DECIMAL(15, 2),
		sell_price DECIMAL(15, 2),
		effect_type VARCHAR(32),
		effect_config JSON,
		active BOOLEAN NOT NULL DEFAULT TRUE,
		created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
		updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
		UNIQUE KEY items_guild_key_unique (guild_id, item_key),
		UNIQUE KEY items_guild_id_unique (guild_id, id),
		INDEX items_guild_active_idx (guild_id, active),
		CHECK (max_stack IS NULL OR max_stack >= 1),
		CHECK (purchase_price IS NULL OR purchase_price >= 0.01),
		CHECK (sell_price IS NULL OR sell_price >= 0.01)
	)`,
	`CREATE TABLE IF NOT EXISTS inventories (
		guild_id VARCHAR(255) NOT NULL,
		user_id VARCHAR(255) NOT NULL,
		item_id BIGINT NOT NULL,
		quantity INT NOT NULL,
		updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
		PRIMARY KEY (guild_id, user_id, item_id),
		INDEX inventories_user_idx (guild_id, user_id),
		INDEX inventories_item_fk (guild_id, item_id),
		FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
		FOREIGN KEY (guild_id, item_id) REFERENCES items(guild_id, id) ON DELETE RESTRICT,
		CHECK (quantity >= 1)
	)`,
	`CREATE TABLE IF NOT EXISTS item_movements (
		id BIGINT AUTO_INCREMENT PRIMARY KEY,
		guild_id VARCHAR(255) NOT NULL,
		user_id VARCHAR(255) NOT NULL,
		item_id BIGINT NOT NULL,
		quantity_delta INT NOT NULL,
		movement_type VARCHAR(32) NOT NULL,
		reference_type VARCHAR(32),
		reference_id VARCHAR(64),
		created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
		INDEX item_movements_user_idx (guild_id, user_id, created_at),
		INDEX item_movements_item_fk (guild_id, item_id),
		INDEX item_movements_reference_idx (guild_id, reference_type, reference_id),
		FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
		FOREIGN KEY (guild_id, item_id) REFERENCES items(guild_id, id) ON DELETE RESTRICT,
		CHECK (quantity_delta <> 0)
	)`,
	`CREATE TABLE IF NOT EXISTS item_uses (
		id CHAR(36) PRIMARY KEY,
		guild_id VARCHAR(255) NOT NULL,
		user_id VARCHAR(255) NOT NULL,
		item_id BIGINT NOT NULL,
		quantity INT NOT NULL DEFAULT 1,
		status VARCHAR(16) NOT NULL DEFAULT 'pending',
		effect_type VARCHAR(32) NOT NULL,
		effect_config JSON NOT NULL,
		error_message VARCHAR(255),
		created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
		completed_at TIMESTAMP NULL,
		INDEX item_uses_user_idx (guild_id, user_id, created_at),
		INDEX item_uses_item_fk (guild_id, item_id),
		FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
		FOREIGN KEY (guild_id, item_id) REFERENCES items(guild_id, id) ON DELETE RESTRICT,
		CHECK (quantity >= 1)
	)`,
	`CREATE TABLE IF NOT EXISTS guild_settings (
		guild_id VARCHAR(255) PRIMARY KEY,
		currency_unit VARCHAR(16) NOT NULL DEFAULT 'coin',
		public_balance_enabled BOOLEAN NOT NULL DEFAULT TRUE,
		ranking_enabled BOOLEAN NOT NULL DEFAULT TRUE,
		attendance_reward DECIMAL(15, 2) NOT NULL DEFAULT 0.00,
		voice_activity_reward DECIMAL(15, 2) NOT NULL DEFAULT 0.00,
		voice_activity_daily_cap DECIMAL(15, 2) NOT NULL DEFAULT 0.00,
		daily_memory_reward DECIMAL(15, 2) NOT NULL DEFAULT 0.00,
		monthly_burn_enabled BOOLEAN NOT NULL DEFAULT TRUE,
		monthly_burn_basis_points INT NOT NULL DEFAULT 1000,
		monthly_burn_day TINYINT NOT NULL DEFAULT 1,
		monthly_burn_hour TINYINT NOT NULL DEFAULT 12,
		monthly_burn_minute TINYINT NOT NULL DEFAULT 0,
		monthly_burn_next_at BIGINT,
		notification_channel_id VARCHAR(255),
		world_category_id VARCHAR(255),
		world_access_role_id VARCHAR(255),
		world_lobby_channel_id VARCHAR(255),
		world_spawn_x DOUBLE NOT NULL DEFAULT 20,
		world_spawn_y DOUBLE NOT NULL DEFAULT 15,
		fiat_economy_enabled BOOLEAN NOT NULL DEFAULT FALSE,
		fiat_currency_code CHAR(3) NOT NULL DEFAULT 'KRW',
		exchange_rate_public BOOLEAN NOT NULL DEFAULT FALSE,
		reserve_public BOOLEAN NOT NULL DEFAULT FALSE,
		supply_public BOOLEAN NOT NULL DEFAULT FALSE,
		fiat_payout_notice VARCHAR(1000),
		created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
		updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
	)`,
	`CREATE TABLE IF NOT EXISTS world_rooms (
		id CHAR(36) PRIMARY KEY,
		guild_id VARCHAR(255) NOT NULL,
		name VARCHAR(80) NOT NULL,
		x INT NOT NULL,
		y INT NOT NULL,
		width INT NOT NULL,
		height INT NOT NULL,
		discord_voice_channel_id VARCHAR(255),
		status VARCHAR(16) NOT NULL DEFAULT 'creating',
		created_by VARCHAR(255) NOT NULL,
		created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
		updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
		UNIQUE KEY world_rooms_guild_channel_unique (guild_id, discord_voice_channel_id),
		INDEX world_rooms_guild_status_idx (guild_id, status),
		FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE RESTRICT,
		CHECK (width >= 2 AND height >= 2)
	)`,
	`CREATE TABLE IF NOT EXISTS world_positions (
		guild_id VARCHAR(255) NOT NULL,
		user_id VARCHAR(255) NOT NULL,
		x DOUBLE NOT NULL,
		y DOUBLE NOT NULL,
		updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
		PRIMARY KEY (guild_id, user_id),
		FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
	)`,
	`CREATE TABLE IF NOT EXISTS world_walls (
		id CHAR(36) PRIMARY KEY,
		guild_id VARCHAR(255) NOT NULL,
		x INT NOT NULL,
		y INT NOT NULL,
		width INT NOT NULL,
		height INT NOT NULL,
		orientation VARCHAR(10) NOT NULL DEFAULT 'horizontal',
		created_by VARCHAR(255) NOT NULL,
		created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
		INDEX world_walls_guild_idx (guild_id),
		FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE RESTRICT,
		CHECK (width >= 1 AND height >= 1)
	)`,
	`CREATE TABLE IF NOT EXISTS world_doors (
		id CHAR(36) PRIMARY KEY,
		guild_id VARCHAR(255) NOT NULL,
		x INT NOT NULL,
		y INT NOT NULL,
		orientation VARCHAR(10) NOT NULL,
		length INT NOT NULL DEFAULT 1,
		password_hash VARCHAR(255),
		is_open BOOLEAN NOT NULL DEFAULT FALSE,
		created_by VARCHAR(255) NOT NULL,
		created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
		INDEX world_doors_guild_idx (guild_id),
		FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE RESTRICT,
		CHECK (length BETWEEN 1 AND 2)
	)`,
	`CREATE TABLE IF NOT EXISTS world_tile_types (
		id CHAR(36) PRIMARY KEY,
		guild_id VARCHAR(255) NOT NULL,
		name VARCHAR(40) NOT NULL,
		image_data VARCHAR(64) NOT NULL,
		created_by VARCHAR(255) NOT NULL,
		created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
		INDEX world_tile_types_guild_idx (guild_id),
		FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE RESTRICT
	)`,
	`CREATE TABLE IF NOT EXISTS world_tiles (
		guild_id VARCHAR(255) NOT NULL,
		x INT NOT NULL,
		y INT NOT NULL,
		tile_type VARCHAR(36) NOT NULL,
		updated_by VARCHAR(255) NOT NULL,
		updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
		PRIMARY KEY (guild_id, x, y),
		FOREIGN KEY (updated_by) REFERENCES users(id) ON DELETE RESTRICT
	)`,
	`CREATE TABLE IF NOT EXISTS world_props (
		id CHAR(36) PRIMARY KEY,
		guild_id VARCHAR(255) NOT NULL,
		name VARCHAR(40) NOT NULL,
		emoji VARCHAR(32) NOT NULL,
		image_data VARCHAR(64),
		alternate_image_data VARCHAR(64),
		action_config VARCHAR(255),
		x INT NOT NULL,
		y INT NOT NULL,
		width INT NOT NULL DEFAULT 1,
		height INT NOT NULL DEFAULT 1,
		action_type VARCHAR(16),
		teleport_x DOUBLE,
		teleport_y DOUBLE,
		sign_text VARCHAR(500),
		created_by VARCHAR(255) NOT NULL,
		created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
		INDEX world_props_guild_idx (guild_id),
		FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE RESTRICT,
		CHECK (width BETWEEN 1 AND 32 AND height BETWEEN 1 AND 32)
	)`,
	`CREATE TABLE IF NOT EXISTS world_canvas_cells (
		guild_id VARCHAR(255) NOT NULL, prop_id CHAR(36) NOT NULL,
		cell_x INT NOT NULL, cell_y INT NOT NULL, image_data VARCHAR(64) NOT NULL,
		updated_by VARCHAR(255) NOT NULL, updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
		PRIMARY KEY (guild_id, prop_id, cell_x, cell_y), INDEX world_canvas_cells_prop_idx (guild_id, prop_id),
		FOREIGN KEY (prop_id) REFERENCES world_props(id) ON DELETE CASCADE,
		FOREIGN KEY (updated_by) REFERENCES users(id) ON DELETE RESTRICT
	)`,
	`CREATE TABLE IF NOT EXISTS monthly_burn_runs (
		guild_id VARCHAR(255) NOT NULL,
		burn_period CHAR(7) NOT NULL,
		total_amount DECIMAL(30, 2) NOT NULL,
		accounts_affected INT NOT NULL,
		executed_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
		PRIMARY KEY (guild_id, burn_period),
		INDEX monthly_burn_runs_executed_idx (executed_at)
	)`,
	`CREATE TABLE IF NOT EXISTS role_subscription_plans (
		id BIGINT AUTO_INCREMENT PRIMARY KEY, guild_id VARCHAR(255) NOT NULL,
		role_id VARCHAR(255) NOT NULL, name VARCHAR(100) NOT NULL,
		monthly_price DECIMAL(15, 2) NOT NULL, active BOOLEAN NOT NULL DEFAULT TRUE,
		created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
		UNIQUE KEY role_subscription_plans_guild_role (guild_id, role_id),
		INDEX role_subscription_plans_guild_active (guild_id, active), CHECK (monthly_price >= 0.01)
	)`,
	`CREATE TABLE IF NOT EXISTS role_subscriptions (
		id BIGINT AUTO_INCREMENT PRIMARY KEY, plan_id BIGINT NOT NULL, guild_id VARCHAR(255) NOT NULL,
		user_id VARCHAR(255) NOT NULL, status VARCHAR(16) NOT NULL DEFAULT 'active', next_charge_at BIGINT,
		last_error VARCHAR(255), created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
		updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
		UNIQUE KEY role_subscriptions_plan_user (plan_id, user_id),
		INDEX role_subscriptions_due (status, next_charge_at),
		FOREIGN KEY (plan_id) REFERENCES role_subscription_plans(id) ON DELETE CASCADE,
		FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
	)`,
	`CREATE TABLE IF NOT EXISTS scheduled_transfers (
		id BIGINT AUTO_INCREMENT PRIMARY KEY, guild_id VARCHAR(255) NOT NULL,
		sender_id VARCHAR(255) NOT NULL, recipient_id VARCHAR(255) NOT NULL, amount DECIMAL(15, 2) NOT NULL,
		schedule_type VARCHAR(16) NOT NULL, interval_days INT, weekday TINYINT, month_day TINYINT,
		run_hour TINYINT NOT NULL, run_minute TINYINT NOT NULL, next_run_at BIGINT NOT NULL,
		status VARCHAR(16) NOT NULL DEFAULT 'active', last_error VARCHAR(255),
		total_transferred DECIMAL(30, 2) NOT NULL DEFAULT 0.00,
		created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
		updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
		INDEX scheduled_transfers_sender (guild_id, sender_id, status),
		INDEX scheduled_transfers_due (status, next_run_at),
		FOREIGN KEY (sender_id) REFERENCES users(id) ON DELETE CASCADE,
		FOREIGN KEY (recipient_id) REFERENCES users(id) ON DELETE CASCADE, CHECK (amount >= 0.01)
	)`,
	`CREATE TABLE IF NOT EXISTS automatic_payment_runs (
		id BIGINT AUTO_INCREMENT PRIMARY KEY, payment_type VARCHAR(24) NOT NULL,
		reference_id BIGINT NOT NULL, run_key VARCHAR(32) NOT NULL, guild_id VARCHAR(255) NOT NULL,
		amount DECIMAL(15, 2) NOT NULL, status VARCHAR(16) NOT NULL, error_message VARCHAR(255),
		created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
		UNIQUE KEY automatic_payment_runs_once (payment_type, reference_id, run_key),
		INDEX automatic_payment_runs_guild_created (guild_id, created_at)
	)`,
	`CREATE TABLE IF NOT EXISTS voice_activity_rewards (
		guild_id VARCHAR(255) NOT NULL,
		user_id VARCHAR(255) NOT NULL,
		reward_bucket BIGINT NOT NULL,
		reward_date DATE NOT NULL,
		channel_id VARCHAR(255) NOT NULL,
		participant_count INT NOT NULL,
		amount DECIMAL(15, 2) NOT NULL,
		created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
		PRIMARY KEY (guild_id, user_id, reward_bucket),
		INDEX voice_activity_rewards_guild_date_idx (guild_id, reward_date),
		FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
		CHECK (amount >= 0.01)
	)`,
	`CREATE TABLE IF NOT EXISTS member_activity_daily (
		guild_id VARCHAR(255) NOT NULL,
		user_id VARCHAR(255) NOT NULL,
		activity_date DATE NOT NULL,
		message_count INT UNSIGNED NOT NULL DEFAULT 0,
		reaction_count INT UNSIGNED NOT NULL DEFAULT 0,
		voice_seconds INT UNSIGNED NOT NULL DEFAULT 0,
		updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
		PRIMARY KEY (guild_id, user_id, activity_date),
		INDEX member_activity_daily_guild_date_idx (guild_id, activity_date),
		FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
	)`,
	`CREATE TABLE IF NOT EXISTS guild_message_activity_half_hourly (
		guild_id VARCHAR(255) NOT NULL,
		activity_date DATE NOT NULL,
		half_hour_slot TINYINT UNSIGNED NOT NULL,
		message_count INT UNSIGNED NOT NULL DEFAULT 0,
		PRIMARY KEY (guild_id, activity_date, half_hour_slot),
		CHECK (half_hour_slot < 48)
	)`,
	`CREATE TABLE IF NOT EXISTS guild_activity_score_half_hourly (
		guild_id VARCHAR(255) NOT NULL,
		activity_date DATE NOT NULL,
		half_hour_slot TINYINT UNSIGNED NOT NULL,
		score BIGINT UNSIGNED NOT NULL,
		PRIMARY KEY (guild_id, activity_date, half_hour_slot),
		CHECK (half_hour_slot < 48)
	)`,
	`CREATE TABLE IF NOT EXISTS member_voice_score_progress (
		guild_id VARCHAR(255) NOT NULL,
		user_id VARCHAR(255) NOT NULL,
		tracked_seconds BIGINT UNSIGNED NOT NULL,
		PRIMARY KEY (guild_id, user_id),
		FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
	)`,
	`CREATE TABLE IF NOT EXISTS guild_activity_reactions (
		guild_id VARCHAR(255) NOT NULL,
		reaction_key BINARY(32) NOT NULL,
		PRIMARY KEY (guild_id, reaction_key)
	)`,
	`CREATE TABLE IF NOT EXISTS attendance_claims (
		guild_id VARCHAR(255) NOT NULL,
		user_id VARCHAR(255) NOT NULL,
		attendance_date DATE NOT NULL,
		reward_amount DECIMAL(15, 2) NOT NULL,
		claimed_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
		PRIMARY KEY (guild_id, user_id, attendance_date),
		INDEX attendance_claims_guild_date_idx (guild_id, attendance_date),
		INDEX attendance_claims_user_idx (user_id),
		FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
		CHECK (reward_amount >= 0.01)
	)`,
	`CREATE TABLE IF NOT EXISTS attendance_streaks (
		guild_id VARCHAR(255) NOT NULL,
		user_id VARCHAR(255) NOT NULL,
		current_streak INT NOT NULL DEFAULT 0,
		longest_streak INT NOT NULL DEFAULT 0,
		last_attendance_date DATE NOT NULL,
		updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
		PRIMARY KEY (guild_id, user_id),
		INDEX attendance_streaks_guild_longest_idx (guild_id, longest_streak, current_streak),
		FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
	)`,
	`CREATE TABLE IF NOT EXISTS attendance_reminder_runs (
		guild_id VARCHAR(255) NOT NULL,
		reminder_date DATE NOT NULL,
		chunk_index INT NOT NULL,
		reservation_id CHAR(36) NOT NULL,
		reserved_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
		sent_at TIMESTAMP NULL DEFAULT NULL,
		PRIMARY KEY (guild_id, reminder_date, chunk_index),
		INDEX attendance_reminder_runs_sent_idx (sent_at)
	)`,
	`CREATE TABLE IF NOT EXISTS daily_memories (
		guild_id VARCHAR(255) NOT NULL,
		user_id VARCHAR(255) NOT NULL,
		memory_date DATE NOT NULL,
		content VARCHAR(1000) NOT NULL,
		created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
		updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
		PRIMARY KEY (guild_id, user_id, memory_date),
		INDEX daily_memories_guild_date_idx (guild_id, memory_date),
		FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
	)`,
	`CREATE TABLE IF NOT EXISTS daily_memory_prompt_runs (
		guild_id VARCHAR(255) NOT NULL,
		prompt_date DATE NOT NULL,
		sent_at TIMESTAMP NULL DEFAULT NULL,
		PRIMARY KEY (guild_id, prompt_date),
		INDEX daily_memory_prompt_runs_sent_idx (sent_at)
	)`,
	`CREATE TABLE IF NOT EXISTS guild_memos (
		guild_id VARCHAR(255) NOT NULL,
		memo_key VARCHAR(100) NOT NULL,
		content MEDIUMTEXT,
		owner_id VARCHAR(255) NOT NULL,
		attachment_name VARCHAR(255),
		attachment_type VARCHAR(255),
		attachment_data LONGBLOB,
		created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
		updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
		PRIMARY KEY (guild_id, memo_key),
		INDEX guild_memos_owner_idx (guild_id, owner_id)
	)`,
	`CREATE TABLE IF NOT EXISTS seotda_sessions (
		id CHAR(36) PRIMARY KEY,
		guild_id VARCHAR(255) NOT NULL,
		channel_id VARCHAR(255) NOT NULL,
		message_id VARCHAR(255),
		operator_id VARCHAR(255) NOT NULL,
		participant_ids JSON NOT NULL,
		hands JSON NOT NULL,
		second_revealed BOOLEAN NOT NULL DEFAULT FALSE,
		created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
		INDEX seotda_sessions_channel (guild_id, channel_id, created_at)
	)`,
	`CREATE TABLE IF NOT EXISTS betting_pools (
		id BIGINT AUTO_INCREMENT PRIMARY KEY,
		guild_id VARCHAR(255) NOT NULL,
		owner_id VARCHAR(255) NOT NULL,
		title VARCHAR(80) NOT NULL,
		betting_mode VARCHAR(16) NOT NULL DEFAULT 'legacy',
		status VARCHAR(16) NOT NULL DEFAULT 'open',
		winner_id VARCHAR(255),
		winning_option VARCHAR(1),
		house_balance DECIMAL(15, 2) NOT NULL DEFAULT 0.00,
		created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
		closed_at TIMESTAMP NULL,
		INDEX betting_pools_guild_status_idx (guild_id, status, created_at),
		INDEX betting_pools_owner_idx (owner_id)
	)`,
	`CREATE TABLE IF NOT EXISTS betting_entries (
		pool_id BIGINT NOT NULL,
		user_id VARCHAR(255) NOT NULL,
		option_key VARCHAR(1),
		amount DECIMAL(15, 2) NOT NULL,
		updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
		PRIMARY KEY (pool_id, user_id),
		INDEX betting_entries_user_idx (user_id),
		FOREIGN KEY (pool_id) REFERENCES betting_pools(id) ON DELETE CASCADE,
		CHECK (amount >= 0.01)
	)`,
	`CREATE TABLE IF NOT EXISTS betting_pool_members (
		pool_id BIGINT NOT NULL,
		user_id VARCHAR(255) NOT NULL,
		joined_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
		PRIMARY KEY (pool_id, user_id),
		INDEX betting_pool_members_user_idx (user_id),
		FOREIGN KEY (pool_id) REFERENCES betting_pools(id) ON DELETE CASCADE,
		FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
	)`,
	`CREATE TABLE IF NOT EXISTS betting_events (
		id BIGINT AUTO_INCREMENT PRIMARY KEY,
		pool_id BIGINT NOT NULL,
		event_type VARCHAR(24) NOT NULL,
		user_id VARCHAR(255),
		option_key VARCHAR(1),
		amount DECIMAL(15, 2),
		created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
		INDEX betting_events_pool_created_idx (pool_id, created_at),
		FOREIGN KEY (pool_id) REFERENCES betting_pools(id) ON DELETE CASCADE,
		FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL
	)`,
	`CREATE TABLE IF NOT EXISTS betting_weighted_results (
		event_id BIGINT NOT NULL,
		user_id VARCHAR(255) NOT NULL,
		weight INT NOT NULL,
		amount DECIMAL(15, 2) NOT NULL,
		PRIMARY KEY (event_id, user_id),
		FOREIGN KEY (event_id) REFERENCES betting_events(id) ON DELETE CASCADE,
		FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
	)`,
	`CREATE TABLE IF NOT EXISTS transactions (
		id BIGINT AUTO_INCREMENT PRIMARY KEY,
		guild_id VARCHAR(255) NOT NULL,
		sender_id VARCHAR(255),
		recipient_id VARCHAR(255),
		amount DECIMAL(15, 2) NOT NULL,
		transaction_type VARCHAR(32) NOT NULL,
		betting_pool_id BIGINT,
		item_use_id CHAR(36),
		created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
		INDEX transactions_guild_created_idx (guild_id, created_at),
		INDEX transactions_sender_idx (sender_id),
		INDEX transactions_recipient_idx (recipient_id),
		INDEX transactions_betting_pool_idx (betting_pool_id),
		INDEX transactions_item_use_idx (item_use_id),
		FOREIGN KEY (sender_id) REFERENCES users(id) ON DELETE SET NULL,
		FOREIGN KEY (recipient_id) REFERENCES users(id) ON DELETE SET NULL,
		FOREIGN KEY (betting_pool_id) REFERENCES betting_pools(id) ON DELETE SET NULL,
		FOREIGN KEY (item_use_id) REFERENCES item_uses(id) ON DELETE SET NULL,
		CHECK (amount >= 0.01)
	)`,
	`CREATE TABLE IF NOT EXISTS fiat_reserves (
		guild_id VARCHAR(255) PRIMARY KEY,
		amount DECIMAL(30, 2) NOT NULL DEFAULT 0.00,
		updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
		CHECK (amount >= 0.00)
	)`,
	`CREATE TABLE IF NOT EXISTS fiat_reserve_events (
		id BIGINT AUTO_INCREMENT PRIMARY KEY, guild_id VARCHAR(255) NOT NULL, event_type VARCHAR(24) NOT NULL,
		amount_delta DECIMAL(30, 2) NOT NULL, reserve_before DECIMAL(30, 2) NOT NULL,
		reserve_after DECIMAL(30, 2) NOT NULL, reason VARCHAR(500), reference_number VARCHAR(120),
		notes VARCHAR(1000), created_by VARCHAR(255) NOT NULL, created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
		transaction_id BIGINT,
		INDEX fiat_reserve_events_guild_created_idx (guild_id, created_at),
		CONSTRAINT fiat_reserve_event_transaction_fk FOREIGN KEY (transaction_id) REFERENCES transactions(id) ON DELETE SET NULL,
		FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE RESTRICT
	)`,
	`CREATE TABLE IF NOT EXISTS currency_redemptions (
		id CHAR(36) PRIMARY KEY, guild_id VARCHAR(255) NOT NULL, user_id VARCHAR(255) NOT NULL,
		administrator_id VARCHAR(255) NOT NULL, token_amount DECIMAL(30, 2) NOT NULL,
		fiat_amount DECIMAL(30, 2) NOT NULL, reserve_before DECIMAL(30, 2) NOT NULL,
		reserve_after DECIMAL(30, 2) NOT NULL, supply_before DECIMAL(30, 2) NOT NULL,
		supply_after DECIMAL(30, 2) NOT NULL, reference_number VARCHAR(120), notes VARCHAR(1000),
		created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP, INDEX currency_redemptions_guild_created_idx (guild_id, created_at),
		FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE RESTRICT,
		FOREIGN KEY (administrator_id) REFERENCES users(id) ON DELETE RESTRICT,
		CHECK (token_amount >= 0.01), CHECK (fiat_amount >= 0.01)
	)`,
	`CREATE TABLE IF NOT EXISTS exchange_rate_history (
		id BIGINT AUTO_INCREMENT PRIMARY KEY, guild_id VARCHAR(255) NOT NULL,
		reserve_amount DECIMAL(30, 2) NOT NULL, token_supply DECIMAL(30, 2) NOT NULL,
		exchange_rate DECIMAL(30, 12), event_type VARCHAR(24) NOT NULL, reserve_event_id BIGINT,
		redemption_id CHAR(36), created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
		INDEX exchange_rate_history_guild_created_idx (guild_id, created_at),
		FOREIGN KEY (reserve_event_id) REFERENCES fiat_reserve_events(id) ON DELETE SET NULL,
		FOREIGN KEY (redemption_id) REFERENCES currency_redemptions(id) ON DELETE SET NULL,
		CHECK (reserve_amount >= 0.00), CHECK (token_supply >= 0.00)
	)`,
	...LOTTERY_TABLES
] as const;

const REPAIRS = [
	`ALTER TABLE member_activity_daily ADD COLUMN IF NOT EXISTS reaction_count INT UNSIGNED NOT NULL DEFAULT 0`,
	`ALTER TABLE items ADD COLUMN IF NOT EXISTS icon_emoji VARCHAR(32) NOT NULL DEFAULT '🎁'`,
	`ALTER TABLE users ADD COLUMN IF NOT EXISTS avatar_url VARCHAR(255)`,
	`ALTER TABLE users ADD COLUMN IF NOT EXISTS created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP`,
	`ALTER TABLE accounts ADD COLUMN IF NOT EXISTS balance DECIMAL(15, 2) DEFAULT 0.00`,
	`ALTER TABLE accounts ADD COLUMN IF NOT EXISTS created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP`,
	`ALTER TABLE accounts ADD UNIQUE INDEX IF NOT EXISTS accounts_guild_user_unique (guild_id, user_id)`,
	`ALTER TABLE sessions ADD COLUMN IF NOT EXISTS created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP`,
	`ALTER TABLE sessions ADD INDEX IF NOT EXISTS sessions_expires_at_idx (expires_at)`,
	`ALTER TABLE user_guilds ADD COLUMN IF NOT EXISTS icon_hash VARCHAR(255)`,
	`ALTER TABLE user_guilds ADD COLUMN IF NOT EXISTS permissions VARCHAR(32) NOT NULL DEFAULT '0'`,
	`ALTER TABLE user_guilds ADD COLUMN IF NOT EXISTS updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP`,
	`ALTER TABLE user_guilds ADD INDEX IF NOT EXISTS user_guilds_guild_idx (guild_id)`,
	`ALTER TABLE guild_settings ADD COLUMN IF NOT EXISTS currency_unit VARCHAR(16) NOT NULL DEFAULT 'coin'`,
	`ALTER TABLE guild_settings ADD COLUMN IF NOT EXISTS public_balance_enabled BOOLEAN NOT NULL DEFAULT TRUE`,
	`ALTER TABLE guild_settings ADD COLUMN IF NOT EXISTS ranking_enabled BOOLEAN NOT NULL DEFAULT TRUE`,
	`ALTER TABLE guild_settings ADD COLUMN IF NOT EXISTS attendance_reward DECIMAL(15, 2) NOT NULL DEFAULT 0.00`,
	`ALTER TABLE guild_settings ADD COLUMN IF NOT EXISTS voice_activity_reward DECIMAL(15, 2) NOT NULL DEFAULT 0.00`,
	`ALTER TABLE guild_settings ADD COLUMN IF NOT EXISTS voice_activity_daily_cap DECIMAL(15, 2) NOT NULL DEFAULT 0.00`,
	`ALTER TABLE guild_settings ADD COLUMN IF NOT EXISTS daily_memory_reward DECIMAL(15, 2) NOT NULL DEFAULT 0.00`,
	`ALTER TABLE guild_settings ADD COLUMN IF NOT EXISTS monthly_burn_enabled BOOLEAN NOT NULL DEFAULT TRUE`,
	`ALTER TABLE guild_settings ADD COLUMN IF NOT EXISTS monthly_burn_basis_points INT NOT NULL DEFAULT 1000`,
	`ALTER TABLE guild_settings ADD COLUMN IF NOT EXISTS monthly_burn_day TINYINT NOT NULL DEFAULT 1`,
	`ALTER TABLE guild_settings ADD COLUMN IF NOT EXISTS monthly_burn_hour TINYINT NOT NULL DEFAULT 12`,
	`ALTER TABLE guild_settings ADD COLUMN IF NOT EXISTS monthly_burn_minute TINYINT NOT NULL DEFAULT 0`,
	`ALTER TABLE guild_settings ADD COLUMN IF NOT EXISTS monthly_burn_next_at BIGINT`,
	`ALTER TABLE monthly_burn_runs MODIFY COLUMN total_amount DECIMAL(30, 2) NOT NULL`,
	`ALTER TABLE guild_settings ADD COLUMN IF NOT EXISTS notification_channel_id VARCHAR(255)`,
	`ALTER TABLE guild_settings ADD COLUMN IF NOT EXISTS world_category_id VARCHAR(255)`,
	`ALTER TABLE guild_settings ADD COLUMN IF NOT EXISTS world_access_role_id VARCHAR(255)`,
	`ALTER TABLE guild_settings ADD COLUMN IF NOT EXISTS world_lobby_channel_id VARCHAR(255)`,
	`ALTER TABLE guild_settings ADD COLUMN IF NOT EXISTS world_spawn_x DOUBLE NOT NULL DEFAULT 20`,
	`ALTER TABLE guild_settings ADD COLUMN IF NOT EXISTS world_spawn_y DOUBLE NOT NULL DEFAULT 15`,
	`ALTER TABLE fiat_reserve_events ADD COLUMN IF NOT EXISTS transaction_id BIGINT`,
	`ALTER TABLE fiat_reserve_events ADD CONSTRAINT fiat_reserve_event_transaction_fk
		FOREIGN KEY IF NOT EXISTS fiat_reserve_event_transaction_fk (transaction_id) REFERENCES transactions(id) ON DELETE SET NULL`,
	`ALTER TABLE guild_settings ADD COLUMN IF NOT EXISTS fiat_economy_enabled BOOLEAN NOT NULL DEFAULT FALSE`,
	`ALTER TABLE guild_settings ADD COLUMN IF NOT EXISTS fiat_currency_code CHAR(3) NOT NULL DEFAULT 'KRW'`,
	`ALTER TABLE guild_settings ADD COLUMN IF NOT EXISTS exchange_rate_public BOOLEAN NOT NULL DEFAULT FALSE`,
	`ALTER TABLE guild_settings ADD COLUMN IF NOT EXISTS reserve_public BOOLEAN NOT NULL DEFAULT FALSE`,
	`ALTER TABLE guild_settings ADD COLUMN IF NOT EXISTS supply_public BOOLEAN NOT NULL DEFAULT FALSE`,
	`ALTER TABLE guild_settings ADD COLUMN IF NOT EXISTS fiat_payout_notice VARCHAR(1000)`,
	`ALTER TABLE world_props ADD COLUMN IF NOT EXISTS image_data VARCHAR(64)`,
	`ALTER TABLE world_props ADD COLUMN IF NOT EXISTS alternate_image_data VARCHAR(64)`,
	`ALTER TABLE world_props ADD COLUMN IF NOT EXISTS action_config VARCHAR(255)`,
	`ALTER TABLE world_props ADD COLUMN IF NOT EXISTS width INT NOT NULL DEFAULT 1`,
	`ALTER TABLE world_props ADD COLUMN IF NOT EXISTS height INT NOT NULL DEFAULT 1`,
	`ALTER TABLE world_props ADD COLUMN IF NOT EXISTS action_type VARCHAR(16)`,
	`ALTER TABLE world_props ADD COLUMN IF NOT EXISTS teleport_x DOUBLE`,
	`ALTER TABLE world_props ADD COLUMN IF NOT EXISTS teleport_y DOUBLE`,
	`ALTER TABLE world_props ADD COLUMN IF NOT EXISTS sign_text VARCHAR(500)`,
	`ALTER TABLE world_doors ADD COLUMN IF NOT EXISTS length INT NOT NULL DEFAULT 1`,
	`ALTER TABLE world_tiles MODIFY COLUMN tile_type VARCHAR(36) NOT NULL`,
	`ALTER TABLE world_walls ADD COLUMN IF NOT EXISTS orientation VARCHAR(10) NOT NULL DEFAULT 'horizontal'`,
	`UPDATE world_walls SET orientation='vertical' WHERE height > width`,
	`ALTER TABLE guild_settings ADD COLUMN IF NOT EXISTS created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP`,
	`ALTER TABLE guild_settings ADD COLUMN IF NOT EXISTS updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP`,
	`ALTER TABLE transactions ADD COLUMN IF NOT EXISTS transaction_type VARCHAR(32) NOT NULL DEFAULT 'transfer'`,
	`ALTER TABLE transactions ADD COLUMN IF NOT EXISTS betting_pool_id BIGINT`,
	`ALTER TABLE transactions ADD COLUMN IF NOT EXISTS item_use_id CHAR(36)`,
	`ALTER TABLE transactions ADD COLUMN IF NOT EXISTS created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP`,
	`ALTER TABLE transactions ADD INDEX IF NOT EXISTS transactions_guild_created_idx (guild_id, created_at)`,
	`ALTER TABLE transactions ADD INDEX IF NOT EXISTS transactions_sender_idx (sender_id)`,
	`ALTER TABLE transactions ADD INDEX IF NOT EXISTS transactions_recipient_idx (recipient_id)`,
	`ALTER TABLE transactions ADD INDEX IF NOT EXISTS transactions_betting_pool_idx (betting_pool_id)`,
	`ALTER TABLE transactions ADD INDEX IF NOT EXISTS transactions_item_use_idx (item_use_id)`,
	`ALTER TABLE betting_pools ADD COLUMN IF NOT EXISTS betting_mode VARCHAR(16) NOT NULL DEFAULT 'legacy'`,
	`ALTER TABLE betting_pools ADD COLUMN IF NOT EXISTS winning_option VARCHAR(1)`,
	`ALTER TABLE betting_pools ADD COLUMN IF NOT EXISTS house_balance DECIMAL(15, 2) NOT NULL DEFAULT 0.00`,
	`ALTER TABLE betting_entries ADD COLUMN IF NOT EXISTS option_key VARCHAR(1)`
] as const;

async function repairItemUseForeignKey(connection: SQL, databaseName: string): Promise<void> {
	const rows = await connection`
		SELECT 1
		FROM information_schema.KEY_COLUMN_USAGE
		WHERE TABLE_SCHEMA=${databaseName}
			AND TABLE_NAME='transactions'
			AND COLUMN_NAME='item_use_id'
			AND REFERENCED_TABLE_SCHEMA=${databaseName}
			AND REFERENCED_TABLE_NAME='item_uses'
			AND REFERENCED_COLUMN_NAME='id'
		LIMIT 1
	`;
	if (rows.length > 0) return;
	await connection.unsafe(
		'ALTER TABLE transactions ADD FOREIGN KEY (item_use_id) REFERENCES item_uses(id) ON DELETE SET NULL'
	);
}

const EXCHANGE_RATE_HISTORY_TRIGGER = `
	CREATE TRIGGER transactions_exchange_rate_history_after_insert
	AFTER INSERT ON transactions FOR EACH ROW
	INSERT INTO exchange_rate_history (guild_id, reserve_amount, token_supply, exchange_rate, event_type)
	SELECT NEW.guild_id, snapshot.reserve_amount, snapshot.token_supply,
		CASE WHEN snapshot.token_supply > 0.00 THEN snapshot.reserve_amount / snapshot.token_supply ELSE NULL END,
		'supply_change'
	FROM (
		SELECT fiat_reserves.amount AS reserve_amount,
			(SELECT COALESCE(SUM(balance), 0.00) FROM accounts WHERE guild_id=NEW.guild_id) +
			(SELECT COALESCE(SUM(betting_entries.amount), 0.00)
			 FROM betting_entries JOIN betting_pools ON betting_pools.id=betting_entries.pool_id
			 WHERE betting_pools.guild_id=NEW.guild_id AND betting_pools.status='open') +
			(SELECT COALESCE(SUM(house_balance), 0.00) FROM betting_pools
			 WHERE guild_id=NEW.guild_id AND status<>'archived') AS token_supply
		FROM fiat_reserves JOIN guild_settings ON guild_settings.guild_id=fiat_reserves.guild_id
		WHERE fiat_reserves.guild_id=NEW.guild_id AND guild_settings.fiat_economy_enabled=TRUE
	) AS snapshot
	WHERE NEW.transaction_type IN (
		'mint', 'burn', 'attendance', 'voice_activity', 'daily_memory', 'monthly_burn',
		'role_subscription', 'item_use', 'item_purchase', 'item_sale'
	)
`;

async function repairExchangeRateHistoryTrigger(
	connection: SQL,
	databaseName: string
): Promise<void> {
	const rows = await connection`
		SELECT 1 FROM information_schema.TRIGGERS
		WHERE TRIGGER_SCHEMA=${databaseName} AND TRIGGER_NAME='transactions_exchange_rate_history_after_insert'
		LIMIT 1
	`;
	if (rows.length === 0) await connection.unsafe(EXCHANGE_RATE_HISTORY_TRIGGER);
}

function databaseUrl(databaseName?: string): string {
	const required = ['DB_USER', 'DB_PASS', 'DB_HOST', 'DB_PORT', 'DB_NAME'] as const;
	const missing = required.filter((key) => !process.env[key]);
	if (missing.length > 0) {
		throw new Error(`Missing database environment variables: ${missing.join(', ')}`);
	}

	const url = new URL('mysql://localhost');
	url.username = process.env.DB_USER!;
	url.password = process.env.DB_PASS!;
	url.hostname = process.env.DB_HOST!;
	url.port = process.env.DB_PORT!;
	if (databaseName) url.pathname = `/${databaseName}`;
	return url.toString();
}

async function initializeDatabase(): Promise<SQL> {
	const databaseName = process.env.DB_NAME!;
	if (!/^[A-Za-z0-9_$]+$/.test(databaseName)) {
		throw new Error('DB_NAME may only contain letters, numbers, underscores, and dollar signs.');
	}

	let connection = new SQL(databaseUrl(databaseName));
	try {
		await connection.unsafe('SELECT 1');
	} catch {
		await connection.close();
		const admin = new SQL(databaseUrl());
		try {
			await admin.unsafe(`CREATE DATABASE IF NOT EXISTS \`${databaseName}\``);
		} finally {
			await admin.close();
		}
		connection = new SQL(databaseUrl(databaseName));
	}

	try {
		for (const statement of TABLES) await connection.unsafe(statement);
		const guards =
			await connection`SELECT 1 FROM information_schema.TRIGGERS WHERE TRIGGER_SCHEMA=${databaseName} AND TRIGGER_NAME='accounts_lottery_fund_guard'`;
		if (!guards.length) await connection.unsafe(LOTTERY_ACCOUNT_GUARD);
		for (const statement of REPAIRS) await connection.unsafe(statement);
		for (const statement of [...CBP_TABLES, ...DEALER_TABLES]) await connection.unsafe(statement);
		await connection.unsafe(
			'ALTER TABLE fluer_policy ADD COLUMN IF NOT EXISTS purchase_lot_price DECIMAL(15,2) NOT NULL DEFAULT 0.20 CHECK (purchase_lot_price > 0)'
		);
		await connection.unsafe(
			'ALTER TABLE cbp_sessions ADD COLUMN IF NOT EXISTS ended_at TIMESTAMP NULL, ADD COLUMN IF NOT EXISTS notification_channel_id VARCHAR(20), ADD COLUMN IF NOT EXISTS notification_message_id VARCHAR(20)'
		);
		await connection.unsafe(
			'ALTER TABLE cbp_participants ADD COLUMN IF NOT EXISTS reserved_action VARCHAR(9), ADD COLUMN IF NOT EXISTS reserved_call_ceiling INT UNSIGNED'
		);
		await connection.unsafe(
			'ALTER TABLE cbp_rounds ADD COLUMN IF NOT EXISTS turn_deadline_at TIMESTAMP(3) NULL DEFAULT NULL, ADD COLUMN IF NOT EXISTS finish_reserved_by VARCHAR(255), ADD INDEX IF NOT EXISTS cbp_turn_deadlines (status, turn_deadline_at)'
		);
		await connection`
			UPDATE cbp_rounds SET turn_deadline_at=TIMESTAMPADD(SECOND, ${TURN_TIMEOUT_SECONDS}, CURRENT_TIMESTAMP(3))
			WHERE status='BETTING' AND turn_user_id IS NOT NULL AND turn_deadline_at IS NULL
		`;
		const shortRolePlanNames = await connection`
			SELECT 1 FROM information_schema.COLUMNS
			WHERE TABLE_SCHEMA=${databaseName} AND TABLE_NAME='role_subscription_plans'
				AND COLUMN_NAME='name' AND CHARACTER_MAXIMUM_LENGTH < 100
		`;
		if (shortRolePlanNames.length)
			await connection.unsafe('ALTER TABLE role_subscription_plans MODIFY COLUMN name VARCHAR(100) NOT NULL');
		await repairItemUseForeignKey(connection, databaseName);
		await repairExchangeRateHistoryTrigger(connection, databaseName);
		return connection;
	} catch (error) {
		await connection.close();
		throw error;
	}
}

export function getDB(): Promise<SQL> {
	if (!dbPromise) {
		dbPromise = initializeDatabase().catch((error) => {
			dbPromise = null;
			throw error;
		});
	}
	return dbPromise;
}

export async function closeDB(): Promise<void> {
	const current = dbPromise;
	dbPromise = null;
	if (!current) return;
	const db = await current;
	await db.close();
}
