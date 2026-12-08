#!/bin/bash
# Run as root in a Proxmox node's shell. Creates a small Ubuntu 26.04 VM for Botlr from the official cloud image.
# Usage: VMID=109 VM_USER=me SSH_KEY="ssh-ed25519 AAAA... me@laptop" STORAGE=local-lvm BRIDGE=vmbr0 ./proxmox-create-vm.sh
set -euo pipefail
VMID=${VMID:?set VMID, e.g. VMID=109}
VM_USER=${VM_USER:?set VM_USER, the login user to create}
SSH_KEY=${SSH_KEY:?set SSH_KEY to your public key}
STORAGE=${STORAGE:-local-lvm}
BRIDGE=${BRIDGE:-vmbr0}
IMG=/var/lib/vz/template/ubuntu-26.04-server-cloudimg-amd64.img

qm status "$VMID" >/dev/null 2>&1 && { echo "VM $VMID already exists, stopping."; exit 1; }
[ -f "$IMG" ] || wget -q --show-progress -O "$IMG" https://cloud-images.ubuntu.com/releases/26.04/release/ubuntu-26.04-server-cloudimg-amd64.img
KEYFILE=$(mktemp); echo "$SSH_KEY" > "$KEYFILE"

qm create "$VMID" --name botlr --memory 2048 --cores 2 --cpu x86-64-v2-AES --ostype l26 --onboot 1 \
  --net0 "virtio,bridge=$BRIDGE" --scsihw virtio-scsi-single --agent enabled=1 \
  --serial0 socket --vga serial0 --description "Botlr: bot task board. Docker + Tailscale."
qm set "$VMID" --scsi0 "$STORAGE:0,import-from=$IMG,iothread=1,discard=on"
qm resize "$VMID" scsi0 20G
qm set "$VMID" --ide2 "$STORAGE:cloudinit" --boot order=scsi0
qm set "$VMID" --ciuser "$VM_USER" --sshkeys "$KEYFILE" --ipconfig0 ip=dhcp
rm -f "$KEYFILE"
qm start "$VMID"
echo "VM $VMID started. First boot installs updates; SSH in after a few minutes."
