//! The client address a per-IP window keys on (cut 11.4 I4 / OQ-B): the forwarded address is read ONLY when the
//! socket peer is inside `TRUSTED_PROXY_ADDRS`; otherwise the socket peer is the key.
//!
//! A missing socket peer means "no per-IP key", never a global window: `server-dev` and the `oneshot` tests serve
//! without connect info, and one shared window there would refuse everybody.

use std::net::{IpAddr, SocketAddr};

use axum::extract::ConnectInfo;
use axum::http::{Extensions, HeaderMap};

/// The header the proxy replaces with the real client's address.
pub const FORWARDED_FOR: &str = "x-forwarded-for";

/// One range of `TRUSTED_PROXY_ADDRS`: an address and a prefix length.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Cidr {
    /// The network address.
    network: IpAddr,
    /// The prefix length, in bits.
    prefix: u8,
}

/// Why a range was refused. The text is a static rule, never a value.
const SHAPE: &str = "must be an address and a prefix, such as 127.0.0.1/32";

impl Cidr {
    /// Parses `address/prefix` (an IPv6 address is written without brackets); the prefix must fit the family.
    pub fn parse(text: &str) -> Result<Cidr, &'static str> {
        let (address, prefix) = text.split_once('/').ok_or(SHAPE)?;
        let network: IpAddr = address.parse().map_err(|_| SHAPE)?;
        let prefix: u8 = prefix.parse().map_err(|_| SHAPE)?;
        let bits = match network {
            IpAddr::V4(_) => 32,
            IpAddr::V6(_) => 128,
        };
        if prefix > bits {
            return Err(SHAPE);
        }
        Ok(Cidr { network, prefix })
    }

    /// Whether `ip` is inside the range. Two families never match.
    pub fn contains(&self, ip: IpAddr) -> bool {
        match (self.network, ip) {
            (IpAddr::V4(network), IpAddr::V4(ip)) => {
                let (network, ip) = (u128::from(u32::from(network)), u128::from(u32::from(ip)));
                masked(network, self.prefix, 32) == masked(ip, self.prefix, 32)
            }
            (IpAddr::V6(network), IpAddr::V6(ip)) => {
                masked(u128::from(network), self.prefix, 128)
                    == masked(u128::from(ip), self.prefix, 128)
            }
            _ => false,
        }
    }
}

/// The first `prefix` bits of `address`, whose family is `bits` wide.
fn masked(address: u128, prefix: u8, bits: u32) -> u128 {
    if prefix == 0 {
        0
    } else {
        address & (!0u128 << (bits - u32::from(prefix)))
    }
}

/// The address a per-IP window keys on, or `None` when the request carries no socket peer (no per-IP key, never a
/// global window). The first `X-Forwarded-For` element is read only when the peer is inside `trusted`; the proxy
/// replaces that header with the real client, so its first element is the client.
pub fn client_addr(
    extensions: &Extensions,
    headers: &HeaderMap,
    trusted: &[Cidr],
) -> Option<IpAddr> {
    let peer = extensions.get::<ConnectInfo<SocketAddr>>()?.0.ip();
    if trusted.iter().any(|range| range.contains(peer)) {
        let forwarded = headers
            .get(FORWARDED_FOR)
            .and_then(|value| value.to_str().ok())
            .and_then(|value| value.split(',').next())
            .map(str::trim)
            .and_then(|element| element.parse::<IpAddr>().ok());
        if forwarded.is_some() {
            return forwarded;
        }
    }
    Some(peer)
}
