#![no_std]
//! Claimable escrow for Hiy drops. Scaffold only: no behaviour yet.
//! Built in a later phase (claim PUBLIC key stored at create time, claimant signs (drop_id, recipient)).

use soroban_sdk::{contract, contractimpl};

#[contract]
pub struct Escrow;

#[contractimpl]
impl Escrow {}
