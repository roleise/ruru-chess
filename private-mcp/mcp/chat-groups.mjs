/** Model-facing tool sets. Each uses the same native Ruru session and token. */
const board = ['read_help','show_help','list_sessions','get_position','get_game_segment','render_diagram_svg','validate_fen','valid_moves','go_to_move','previous_move','next_move','go_to_start','go_to_end'];
const database = ['list_databases','get_database_info','create_database','import_file','copy_games','search_games','get_games','search_players','search_tournaments','switch_database','get_filter','open_game'];
const analysis = ['list_engines','list_kibitzers','start_kibitzer','stop_kibitzer','get_analysis','add_kibitzer','remove_kibitzer','set_kibitzer_role','set_kibitzer_enabled','reset_kibitzers','set_kibitzer_options','reset_kibitzer_options','save_kibitzer_options_as_default','set_search_moves','restart_engine'];
const game = ['list_engines','list_opening_books','setup_game','start_game','stop_game','resign','offer_draw','accept_draw','play_moves','update_player','new_game','set_fen','set_mode','set_comment','make_move','set_nags','delete_node','promote_variation','promote_transposition','set_board_markup','demote_variation','save_game','open_game','list_databases'];
export const chatGroups = Object.freeze({
  analysis: Object.freeze([...board,...analysis,'set_fen','open_game','list_databases','set_mode']),
  database: Object.freeze([...database,'list_sessions','get_position','set_mode']),
  game: Object.freeze([...board,...game]),
  sync: Object.freeze(['list_sessions','list_sync_sources','sync_source','list_databases','get_database_info','switch_database','get_games','search_games','search_players','create_database']),
});
export function groupTools(group) {
  if (!Object.hasOwn(chatGroups,group)) throw new Error('Unknown MCP chat group: '+group);
  return new Set(chatGroups[group]);
}
