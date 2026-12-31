import { Knex } from "knex";

export async function up(knex: Knex): Promise<void> {
    // Named groups of stacks (this instance only), created by an admin
    await knex.schema.createTable("stack_group", (table) => {
        table.increments("id");
        table.string("name", 50).notNullable().unique();
        table.datetime("created_date").notNullable().defaultTo(knex.fn.now());
    });

    // A stack is in one group at most
    await knex.schema.createTable("stack_group_member", (table) => {
        table.increments("id");
        table.integer("group_id").unsigned().notNullable();
        table.string("stack_name", 255).notNullable().unique();
    });
}

export async function down(knex: Knex): Promise<void> {
    await knex.schema.dropTable("stack_group_member");
    await knex.schema.dropTable("stack_group");
}
