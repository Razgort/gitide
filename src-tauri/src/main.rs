// Keep the console window hidden in release builds; it is useful in dev.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    gitide_lib::run()
}
