int main() {
    // Check the compound write inside a branch.
    int a[] = {2147483647};
    if (true) a[0] += 1;
}
