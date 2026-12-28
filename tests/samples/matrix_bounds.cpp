#include <iostream>
#include <vector>
int column() { std::cout << "column"; return 0; }
int main() {
    int mode;
    std::cin >> mode;
    int a[2][3] = {};
    std::vector<std::vector<int>> dp(2, std::vector<int>(3, 0));
    int unset[2][3];
    if (mode == 1) std::cout << a[-1][column()];
    if (mode == 2) dp[2][0] = 9;
    if (mode == 3) std::cout << dp[0][3];
    if (mode == 4) a[1][-1] += 1;
    if (mode == 5) unset[0][2] -= 1;
    if (mode == 6) std::cin >> dp[1][3];
    if (mode == 7) dp[0][1] /= 0;
    if (mode == 8) a[1][1] <<= 32;
    if (mode == 9) dp[0][0] = 2147483647;
    if (mode == 9) dp[0][0] += 1;
}
